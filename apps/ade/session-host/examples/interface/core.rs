//! The scripted core: its workspaces and their launches.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use lervo_session_core::ports::{
    CommandOutcome, ConversationMode, Core, Failure, FailureCode, Launch,
};
use serde_json::{Map, Value, json};

use crate::decoder::ScriptDecoder;

/// The session whose index holds the seeded conversation.
pub const HISTORY_SESSION: &str = "ses_history";

/// The Lervo core's code for a workspace it cannot keep whole (ADR-0867).
const REMOVAL_REFUSAL: &str = "workspace_holds_only_copy";

struct Workspace {
    id: &'static str,
    session: &'static str,
    repository: &'static str,
    project: &'static str,
    branch: &'static str,
    title: &'static str,
    mode: ConversationMode,
}

const WORKSPACES: [Workspace; 4] = [
    Workspace {
        id: "wks_history",
        session: HISTORY_SESSION,
        repository: "lervo",
        project: "prj_interface_lervo",
        branch: "desktop-design",
        title: "Design the desktop app",
        mode: ConversationMode::Native,
    },
    Workspace {
        id: "wks_stream",
        session: "ses_stream",
        repository: "lervo",
        project: "prj_interface_lervo",
        branch: "stream-replies",
        title: "Stream a long reply",
        mode: ConversationMode::Native,
    },
    Workspace {
        id: "wks_echo",
        session: "ses_echo",
        repository: "lervo",
        project: "prj_interface_lervo",
        branch: "terminal-echo",
        title: "Echo in the terminal",
        mode: ConversationMode::Cli,
    },
    Workspace {
        id: "wks_deploy",
        session: "ses_deploy",
        repository: "shiflo",
        project: "prj_interface_shiflo",
        branch: "deploy-checks",
        title: "Tidy the deploy checks",
        mode: ConversationMode::Native,
    },
];

/// The conversation `workspace.start` starts, listed from then on. Its instruction is its first
/// turn, so an instruction that names a play runs it in a conversation that has just begun.
const STARTED: Workspace = Workspace {
    id: "wks_started",
    session: "ses_started",
    repository: "lervo",
    project: "prj_interface_lervo",
    branch: "started-work",
    title: "Started work",
    mode: ConversationMode::Native,
};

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
    provider: Provider,
    /// Whether `workspace.start` started its conversation.
    started: AtomicBool,
}

impl InterfaceCore {
    pub fn new(provider: Provider) -> Self {
        Self {
            modes: Mutex::default(),
            provider,
            started: AtomicBool::new(false),
        }
    }

    /// The workspaces the core lists now.
    fn workspaces(&self) -> impl Iterator<Item = &'static Workspace> {
        let started = self.started.load(Ordering::Relaxed).then_some(&STARTED);
        WORKSPACES.iter().chain(started)
    }

    fn mode(&self, workspace: &Workspace) -> ConversationMode {
        self.modes
            .lock()
            .ok()
            .and_then(|modes| modes.get(workspace.id).copied())
            .unwrap_or(workspace.mode)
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
    ) -> Result<Launch, Failure> {
        let workspace = self
            .workspaces()
            .find(|workspace| workspace.id == workspace_id)
            .ok_or(Failure::new(FailureCode::WorkspaceNotFound))?;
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
                    .map(|workspace| listed(workspace, self.mode(workspace)))
                    .collect();
                // Like a current core, it advertises stopping a turn and removing a workspace.
                json!({
                    "workspaces": workspaces,
                    "commands": ["workspace.start", "workspace.list", "repository.list", "decoder.interrupt", "workspace.retire"],
                })
            }
            "repository.list" => json!({ "repositories": [
                { "projectId": "prj_interface_lervo", "name": "lervo" },
                { "projectId": "prj_interface_shiflo", "name": "shiflo" },
            ] }),
            "workspace.start" => {
                self.started.store(true, Ordering::Relaxed);
                let mut launch = self.open(STARTED.id, None).await?;
                launch.initial_input = arguments
                    .get("instruction")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                return Ok(CommandOutcome {
                    result: Map::from_iter([("workspaceId".to_owned(), json!(STARTED.id))]),
                    launch: Some(launch),
                });
            }
            // It removes nothing: it refuses as the Lervo core does when a folder may hold an only
            // copy, so the refusal shows in the real window's header.
            "workspace.retire" => {
                return Err(Failure {
                    core_code: Some(REMOVAL_REFUSAL.to_owned()),
                    ..Failure::new(FailureCode::ApplicationFailed)
                });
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
        let missing = InterfaceCore::new(Provider::Missing);
        for workspace in WORKSPACES {
            let failure = missing.open(workspace.id, None).await.err();
            assert_eq!(
                failure.map(|failure| failure.code),
                Some(FailureCode::ProviderCliUnavailable),
                "{}",
                workspace.id
            );
        }
        let present = InterfaceCore::new(Provider::Present);
        assert!(present.open(WORKSPACES[0].id, None).await.is_ok());
    }

    #[tokio::test]
    async fn a_removal_is_offered_and_refused_with_the_lervo_cores_code() {
        let core = InterfaceCore::new(Provider::Present);
        let listed = core.command("workspace.list", Map::new()).await;
        let offered = listed.is_ok_and(|outcome| {
            outcome.result["commands"]
                .as_array()
                .is_some_and(|commands| commands.contains(&json!("workspace.retire")))
        });
        assert!(offered);
        let failure = core.command("workspace.retire", Map::new()).await.err();
        assert_eq!(
            failure.and_then(|failure| failure.core_code).as_deref(),
            Some(REMOVAL_REFUSAL)
        );
    }

    #[tokio::test]
    async fn a_started_conversation_is_listed_and_its_instruction_is_its_first_turn() {
        let core = InterfaceCore::new(Provider::Present);
        assert!(core.open(STARTED.id, None).await.is_err());
        let arguments = Map::from_iter([("instruction".to_owned(), json!("play tools"))]);
        let started = core.command("workspace.start", arguments).await;
        let first = started
            .ok()
            .and_then(|outcome| outcome.launch)
            .and_then(|launch| launch.initial_input);
        assert_eq!(first.as_deref(), Some("play tools"));
        assert!(
            core.workspaces()
                .any(|workspace| workspace.id == STARTED.id)
        );
    }

    #[tokio::test]
    async fn an_unknown_workspace_is_not_found_whether_or_not_the_provider_is_there() {
        for provider in [Provider::Present, Provider::Missing] {
            let failure = InterfaceCore::new(provider)
                .open("wks_unknown", None)
                .await
                .err();
            assert_eq!(
                failure.map(|failure| failure.code),
                Some(FailureCode::WorkspaceNotFound)
            );
        }
    }
}
