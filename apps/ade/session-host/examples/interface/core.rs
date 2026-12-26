//! The scripted core: four workspaces, their launches, and what it answers each command.

use std::collections::HashMap;
use std::sync::Mutex;

use lervo_session_core::ports::{
    CommandOutcome, ConversationMode, Core, Failure, FailureCode, Launch,
};
use serde_json::{Map, Value, json};

use crate::decoder::ScriptDecoder;
use crate::projects::Projects;
use crate::team::Team;

/// The session whose index holds the seeded conversation.
pub const HISTORY_SESSION: &str = "ses_history";

/// What the scripted core answers when a workspace is removed, with the Lervo core's own codes.
/// It removes nothing itself, so its list stays the same after every answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Removal {
    /// The refusal's code: `workspace_holds_only_copy` for a folder that may hold an only copy
    /// (ADR-0867), `worktrees_unreadable` when its folders could not be read,
    /// `workspace_partly_removed` when something stopped it on the way (ADR-0884), and
    /// `work_not_handed_on` when it was removed but its work was not handed on.
    Refused(&'static str),
    /// It is removed, and its answer names the folder Lervo left (ADR-0884).
    Removed,
}

/// The folder a removal left, if any, or the code of a read that failed.
type Left = Result<Option<&'static str>, &'static str>;

struct Workspace {
    id: &'static str,
    session: &'static str,
    repository: &'static str,
    project: &'static str,
    branch: &'static str,
    title: &'static str,
    mode: ConversationMode,
    /// What each removal in turn answers; the last answer repeats.
    removals: &'static [Removal],
    /// What each `workspace.left` in turn answers after a removal, and the last again: the folder
    /// that stays, or the code of the read's own failure, after which what was left is unknown.
    left: &'static [Left],
}

static WORKSPACES: [Workspace; 4] = [
    Workspace {
        id: "wks_history",
        session: HISTORY_SESSION,
        repository: "lervo",
        project: "prj_interface_lervo",
        branch: "desktop-design",
        title: "Design the desktop app",
        mode: ConversationMode::Native,
        removals: &[Removal::Refused("workspace_holds_only_copy")],
        left: &[Ok(None)],
    },
    Workspace {
        id: "wks_stream",
        session: "ses_stream",
        repository: "lervo",
        project: "prj_interface_lervo",
        branch: "stream-replies",
        title: "Stream a long reply",
        mode: ConversationMode::Native,
        removals: &[Removal::Refused("workspace_partly_removed")],
        left: &[Ok(Some("/Users/lervo/worktrees/lervo/stream-replies"))],
    },
    Workspace {
        id: "wks_echo",
        session: "ses_echo",
        repository: "lervo",
        project: "prj_interface_lervo",
        branch: "terminal-echo",
        title: "Echo in the terminal",
        mode: ConversationMode::Cli,
        removals: &[
            Removal::Refused("worktrees_unreadable"),
            Removal::Refused("work_not_handed_on"),
        ],
        left: &[
            Err("worktrees_unreadable"),
            Err("workspace_members_unknown"),
        ],
    },
    Workspace {
        id: "wks_deploy",
        session: "ses_deploy",
        repository: "shiflo",
        project: "prj_interface_shiflo",
        branch: "deploy-checks",
        title: "Tidy the deploy checks",
        mode: ConversationMode::Native,
        removals: &[Removal::Removed],
        left: &[Ok(Some("/Users/lervo/worktrees/shiflo/deploy-checks"))],
    },
];

/// Whether the scripted providers can start. A core whose provider is missing refuses every open
/// as the Lervo core does when the provider's CLI is not installed, so the open failure shows in
/// the real window: on a first open, or on a reconnect to a core started in its place.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Provider {
    #[default]
    Present,
    Missing,
}

/// The scripted core. Like the Lervo core, it remembers the mode each workspace last opened in,
/// and `workspace.list` reports it, so the interface's mode switch round-trips.
pub struct InterfaceCore {
    modes: Mutex<HashMap<&'static str, ConversationMode>>,
    /// How often each workspace was asked to be removed.
    removals: Asked,
    /// How often each workspace was asked what its removal left.
    reads: Asked,
    provider: Provider,
    team: Team,
    projects: Projects,
}

impl InterfaceCore {
    pub fn new(provider: Provider, team: Team, projects: Projects) -> Self {
        Self {
            modes: Mutex::default(),
            removals: Asked::default(),
            reads: Asked::default(),
            provider,
            team,
            projects,
        }
    }

    /// The workspaces of the projects it has.
    fn workspaces(&self) -> &'static [Workspace] {
        match self.projects {
            Projects::Two => &WORKSPACES,
            Projects::None => &[],
        }
    }

    fn workspace(&self, id: Option<&str>) -> Result<&'static Workspace, Failure> {
        self.workspaces()
            .iter()
            .find(|workspace| Some(workspace.id) == id)
            .ok_or(Failure::new(FailureCode::WorkspaceNotFound))
    }

    /// The workspace a command's arguments name.
    fn named(&self, arguments: &Map<String, Value>) -> Result<&'static Workspace, Failure> {
        self.workspace(arguments.get("workspaceId").and_then(Value::as_str))
    }

    fn mode(&self, workspace: &Workspace) -> ConversationMode {
        self.modes
            .lock()
            .ok()
            .and_then(|modes| modes.get(workspace.id).copied())
            .unwrap_or(workspace.mode)
    }

    /// The folders the removal of `workspace` left, as `leftWorktrees` lists them.
    fn left(&self, workspace: &Workspace) -> Result<Value, Failure> {
        let folder = self.reads.next(workspace.id, workspace.left)?;
        let folders = folder.map_err(refused)?;
        let folders = folders
            .iter()
            .map(|path| json!({ "workspaceId": workspace.id, "path": path }));
        Ok(folders.collect())
    }
}

/// How often each workspace was asked one thing, by its ID.
#[derive(Default)]
struct Asked(Mutex<HashMap<&'static str, usize>>);

impl Asked {
    /// The next of `answers` for `id`; the last one repeats.
    fn next<T: Copy>(&self, id: &'static str, answers: &[T]) -> Result<T, Failure> {
        let failed = || Failure::new(FailureCode::ApplicationFailed);
        let mut asked = self.0.lock().map_err(|_| failed())?;
        let turn = asked.entry(id).or_default();
        let answer = answers.get(*turn).or(answers.last()).copied();
        *turn += 1;
        answer.ok_or_else(failed)
    }
}

impl Core for InterfaceCore {
    type Decoder = ScriptDecoder;

    fn decoder(&self, _launch: &Launch) -> ScriptDecoder {
        ScriptDecoder::default()
    }

    async fn open(
        &self,
        workspace_id: &str,
        mode: Option<ConversationMode>,
        _: Vec<String>,
    ) -> Result<Launch, Failure> {
        let workspace = self.workspace(Some(workspace_id))?;
        if self.provider == Provider::Missing {
            return Err(Failure::new(FailureCode::ProviderCliUnavailable));
        }
        let mode = match mode {
            Some(mode) => {
                if let Ok(mut modes) = self.modes.lock() {
                    modes.insert(workspace.id, mode);
                }
                mode
            }
            None => self.mode(workspace),
        };
        let (program, arguments) = match (workspace.id, mode) {
            (_, ConversationMode::Cli) => ("/bin/cat".to_owned(), Vec::new()),
            ("wks_stream", ConversationMode::Native) => (
                std::env::current_exe()
                    .map_err(|_| Failure::new(FailureCode::ApplicationFailed))?
                    .display()
                    .to_string(),
                vec!["emit".to_owned()],
            ),
            // Other native providers answer each reply with the reply itself.
            _ => (
                std::env::current_exe()
                    .map_err(|_| Failure::new(FailureCode::ApplicationFailed))?
                    .display()
                    .to_string(),
                vec!["echo".to_owned()],
            ),
        };
        Ok(Launch {
            session_id: workspace.session.to_owned(),
            workspace_id: workspace.id.to_owned(),
            mode,
            program,
            arguments,
            environment: Vec::new(),
            working_directory: std::env::temp_dir(),
            provider: "claude".to_owned(),
            initial_input: None,
            initial_images: Vec::new(),
            environment_remove: Vec::new(),
            transcript: false,
            continues: None,
        })
    }

    async fn command(
        &self,
        command: &str,
        arguments: Map<String, Value>,
    ) -> Result<CommandOutcome, Failure> {
        let result = match command {
            "workspace.list" => {
                let workspaces: Vec<Value> = self
                    .workspaces()
                    .iter()
                    .map(|workspace| listed(workspace, self.mode(workspace)))
                    .collect();
                // Like a current core, it advertises stopping a turn and removing a workspace.
                let mut commands = vec![
                    "workspace.start",
                    "workspace.list",
                    "repository.list",
                    "decoder.interrupt",
                    "workspace.retire",
                    "workspace.left",
                ];
                commands.extend(self.team.commands());
                commands.extend(self.projects.commands());
                json!({ "workspaces": workspaces, "commands": commands })
            }
            "agents.list" => self.team.agents(arguments.get("projectId"))?,
            "repository.list" => json!({ "repositories": self.projects.repositories() }),
            // Each workspace answers its removal in its own way, so every answer the interface
            // words can be seen in the real window.
            "workspace.retire" => {
                let workspace = self.named(&arguments)?;
                match self.removals.next(workspace.id, workspace.removals)? {
                    Removal::Refused(code) => return Err(refused(code)),
                    Removal::Removed => json!({
                        "workspaceId": workspace.id,
                        "worktree": "absent",
                        "branch": "kept",
                        "leftWorktrees": self.left(workspace)?,
                    }),
                }
            }
            "workspace.left" => {
                let workspace = self.named(&arguments)?;
                json!({ "workspaceId": workspace.id, "leftWorktrees": self.left(workspace)? })
            }
            _ => return Err(Failure::new(FailureCode::ApplicationFailed)),
        };
        let Value::Object(result) = result else {
            return Err(Failure::new(FailureCode::ApplicationFailed));
        };
        Ok(CommandOutcome {
            result,
            launch: None,
        })
    }
}

/// A command the core refused with `code`, as the core link carries it.
fn refused(code: &str) -> Failure {
    Failure {
        core_code: Some(code.to_owned()),
        ..Failure::new(FailureCode::ApplicationFailed)
    }
}

fn listed(workspace: &Workspace, mode: ConversationMode) -> Value {
    json!({
        "workspaceId": workspace.id,
        "projectId": workspace.project,
        "repositoryName": workspace.repository,
        "branch": workspace.branch,
        "title": workspace.title,
        "provider": "claude",
        "conversationMode": mode.code(),
        "sessionId": workspace.session,
        "preparedAt": "2026-11-23T00:00:00.000Z",
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_core_without_its_provider_refuses_every_open_as_the_lervo_core_does() {
        let missing = InterfaceCore::new(Provider::Missing, Team::None, Projects::Two);
        for workspace in &WORKSPACES {
            let failure = missing.open(workspace.id, None, Vec::new()).await.err();
            assert_eq!(
                failure.map(|failure| failure.code),
                Some(FailureCode::ProviderCliUnavailable),
                "{}",
                workspace.id
            );
        }
        let present = InterfaceCore::new(Provider::Present, Team::None, Projects::Two);
        let opened = present.open(WORKSPACES[0].id, None, Vec::new()).await;
        assert!(opened.is_ok());
    }

    #[tokio::test]
    async fn a_removal_is_offered_and_answered_as_each_workspace_says() {
        let core = InterfaceCore::new(Provider::Present, Team::None, Projects::Two);
        let listed = core.command("workspace.list", Map::new()).await;
        let offered = listed.is_ok_and(|outcome| {
            outcome.result["commands"]
                .as_array()
                .is_some_and(|commands| commands.contains(&json!("workspace.retire")))
        });
        assert!(offered);
        for workspace in &WORKSPACES {
            let named = Map::from_iter([("workspaceId".to_owned(), json!(workspace.id))]);
            // One more than there are answers, since the last one repeats.
            for removal in workspace.removals.iter().chain(workspace.removals.last()) {
                let answer = core.command("workspace.retire", named.clone()).await;
                match (answer, removal) {
                    (Err(failure), Removal::Refused(code)) => {
                        assert_eq!(failure.core_code.as_deref(), Some(*code));
                    }
                    (Ok(outcome), Removal::Removed) => {
                        let path = outcome.result["leftWorktrees"][0]["path"].as_str();
                        assert_eq!(Ok(path), workspace.left[0]);
                    }
                    _ => panic!("{} answered another way", workspace.id),
                }
            }
            for left in workspace.left.iter().chain(workspace.left.last()) {
                let read = core.command("workspace.left", named.clone()).await;
                let read = read.map(|outcome| outcome.result["leftWorktrees"].clone());
                match (read, left) {
                    (Ok(folders), Ok(path)) => assert_eq!(folders[0]["path"].as_str(), *path),
                    (Err(failure), Err(code)) => {
                        assert_eq!(failure.core_code.as_deref(), Some(*code));
                    }
                    _ => panic!("{} was read another way", workspace.id),
                }
            }
        }
    }

    #[tokio::test]
    async fn an_unknown_workspace_is_not_found_whether_or_not_the_provider_is_there() {
        for provider in [Provider::Present, Provider::Missing] {
            let failure = InterfaceCore::new(provider, Team::None, Projects::Two)
                .open("wks_unknown", None, Vec::new())
                .await
                .err();
            assert_eq!(
                failure.map(|failure| failure.code),
                Some(FailureCode::WorkspaceNotFound)
            );
        }
    }
}
