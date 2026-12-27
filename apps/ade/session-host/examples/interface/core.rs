//! The scripted core: how it opens its workspaces, and what it answers each command.

use std::collections::HashMap;
use std::sync::Mutex;

use lervo_session_core::ports::{
    CommandOutcome, ConversationMode, Core, Failure, FailureCode, Launch,
};
use serde_json::{Map, Value, json};

use crate::commands::{
    ADD_PROJECT, INTERRUPT_DECODER, LIST_AGENTS, LIST_REPOSITORIES, LIST_WORKSPACES,
    READ_LEFT_FOLDERS, READ_PROJECTS_LOCATION, RETIRE_WORKSPACE, START_WORKSPACE, TAKE_IMAGES,
    UNDO_PROJECT_HOOKS,
};
use crate::decoder::ScriptDecoder;
use crate::projects::{AddedFolders, Projects};
use crate::refusals::Changes;
use crate::starts;
use crate::team::Team;
use crate::workspaces::{Removal, WORKSPACES, Workspace};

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
    added: AddedFolders,
    changes: Changes,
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
            added: AddedFolders::default(),
            changes: Changes::default(),
        }
    }

    /// The same core, able to add `folders`.
    pub fn adding(self, folders: AddedFolders) -> Self {
        Self {
            added: folders,
            ..self
        }
    }

    /// The same core, answering `changes` as they say.
    pub fn offering(self, changes: Changes) -> Self {
        Self { changes, ..self }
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
        if let Some(answer) = self.changes.answer(command, &arguments) {
            return outcome(answer?);
        }
        let result = match command {
            LIST_WORKSPACES => {
                let workspaces: Vec<Value> = self
                    .workspaces()
                    .iter()
                    .map(|workspace| workspace.listed(self.mode(workspace)))
                    .collect();
                // Like a current core, it advertises stopping a turn and removing a workspace.
                let mut commands = vec![
                    START_WORKSPACE,
                    LIST_WORKSPACES,
                    LIST_REPOSITORIES,
                    INTERRUPT_DECODER,
                    TAKE_IMAGES,
                    RETIRE_WORKSPACE,
                    READ_LEFT_FOLDERS,
                ];
                commands.extend(self.team.commands());
                commands.extend(self.projects.commands());
                commands.extend(self.changes.commands());
                json!({ "workspaces": workspaces, "commands": commands })
            }
            LIST_AGENTS => self.team.agents(arguments.get("projectId"))?,
            LIST_REPOSITORIES => {
                let mut repositories = self.projects.repositories();
                repositories.extend(self.added.listed());
                json!({ "repositories": repositories })
            }
            READ_PROJECTS_LOCATION => self
                .added
                .location()
                .ok_or_else(|| refused("location_unknown"))?,
            ADD_PROJECT => self
                .added
                .add(arguments.get("path"))
                .ok_or_else(|| refused("project_folder_missing"))?,
            UNDO_PROJECT_HOOKS => self
                .added
                .undo_hooks(arguments.get("projectId"))
                .ok_or_else(|| refused("backup_missing"))?,
            START_WORKSPACE => return Err(starts::start(arguments.get("instruction")).await),
            // Each workspace answers its removal in its own way, so every answer the interface
            // words can be seen in the real window.
            RETIRE_WORKSPACE => {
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
            READ_LEFT_FOLDERS => {
                let workspace = self.named(&arguments)?;
                json!({ "workspaceId": workspace.id, "leftWorktrees": self.left(workspace)? })
            }
            _ => return Err(Failure::new(FailureCode::ApplicationFailed)),
        };
        outcome(result)
    }
}

/// A command's answer, which is always an object.
fn outcome(result: Value) -> Result<CommandOutcome, Failure> {
    let Value::Object(result) = result else {
        return Err(Failure::new(FailureCode::ApplicationFailed));
    };
    Ok(CommandOutcome {
        result,
        launch: None,
    })
}

/// A command the core refused with `code`, as the core link carries it.
pub fn refused(code: &str) -> Failure {
    Failure {
        core_code: Some(code.to_owned()),
        ..Failure::new(FailureCode::ApplicationFailed)
    }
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
        let listed = core.command(LIST_WORKSPACES, Map::new()).await;
        let offered = listed.is_ok_and(|outcome| {
            outcome.result["commands"]
                .as_array()
                .is_some_and(|commands| commands.contains(&json!(RETIRE_WORKSPACE)))
        });
        assert!(offered);
        for workspace in &WORKSPACES {
            let named = Map::from_iter([("workspaceId".to_owned(), json!(workspace.id))]);
            // One more than there are answers, since the last one repeats.
            for removal in workspace.removals.iter().chain(workspace.removals.last()) {
                let answer = core.command(RETIRE_WORKSPACE, named.clone()).await;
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
                let read = core.command(READ_LEFT_FOLDERS, named.clone()).await;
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
