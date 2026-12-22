//! The scripted core: four workspaces, their launches, and a decoder for the scripted providers.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use lervo_session_core::ports::{
    CommandOutcome, ConversationMode, Core, Decoded, Failure, FailureCode, Launch, StreamDecoder,
};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};
use serde_json::{Map, Value, json};

use crate::providers::{STOP_LINE, TURN_END};

/// The session whose index holds the seeded conversation.
pub const HISTORY_SESSION: &str = "ses_history";

/// What the scripted core answers when a workspace is removed, with the Lervo core's own codes.
/// It removes nothing itself, so its list stays the same after every answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Removal {
    /// The refusal's code: `workspace_holds_only_copy` for a folder that may hold an only copy
    /// (ADR-0867), `workspace_partly_removed` when something stopped it on the way (ADR-0884), and
    /// `work_not_handed_on` when it was removed but its work was not handed on.
    Refused(&'static str),
    /// It is removed, and its answer names the folder Lervo left (ADR-0884).
    Removed,
}

struct Workspace {
    id: &'static str,
    session: &'static str,
    repository: &'static str,
    project: &'static str,
    branch: &'static str,
    title: &'static str,
    mode: ConversationMode,
    removal: Removal,
    /// What `workspace.left` answers after the removal: the folder that stays, or the code of the
    /// read's own failure, after which what was left is unknown.
    left: Result<Option<&'static str>, &'static str>,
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
        removal: Removal::Refused("workspace_holds_only_copy"),
        left: Ok(None),
    },
    Workspace {
        id: "wks_stream",
        session: "ses_stream",
        repository: "lervo",
        project: "prj_interface_lervo",
        branch: "stream-replies",
        title: "Stream a long reply",
        mode: ConversationMode::Native,
        removal: Removal::Refused("workspace_partly_removed"),
        left: Ok(Some("/Users/lervo/worktrees/lervo/stream-replies")),
    },
    Workspace {
        id: "wks_echo",
        session: "ses_echo",
        repository: "lervo",
        project: "prj_interface_lervo",
        branch: "terminal-echo",
        title: "Echo in the terminal",
        mode: ConversationMode::Cli,
        removal: Removal::Refused("work_not_handed_on"),
        left: Err("git_failed"),
    },
    Workspace {
        id: "wks_deploy",
        session: "ses_deploy",
        repository: "shiflo",
        project: "prj_interface_shiflo",
        branch: "deploy-checks",
        title: "Tidy the deploy checks",
        mode: ConversationMode::Native,
        removal: Removal::Removed,
        left: Ok(Some("/Users/lervo/worktrees/shiflo/deploy-checks")),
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
    provider: Provider,
}

impl InterfaceCore {
    pub fn new(provider: Provider) -> Self {
        Self {
            modes: Mutex::default(),
            provider,
        }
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
        let workspace = WORKSPACES
            .iter()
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
                let workspaces: Vec<Value> = WORKSPACES
                    .iter()
                    .map(|workspace| listed(workspace, self.mode(workspace)))
                    .collect();
                // Like a current core, it advertises stopping a turn and removing a workspace.
                json!({
                    "workspaces": workspaces,
                    "commands": ["workspace.start", "workspace.list", "repository.list", "decoder.interrupt", "workspace.retire", "workspace.left"],
                })
            }
            "repository.list" => json!({ "repositories": [
                { "projectId": "prj_interface_lervo", "name": "lervo" },
                { "projectId": "prj_interface_shiflo", "name": "shiflo" },
            ] }),
            // Each workspace answers its removal in its own way, so every answer the interface
            // words can be seen in the real window.
            "workspace.retire" => {
                let workspace = named(&arguments)?;
                match workspace.removal {
                    Removal::Refused(code) => return Err(refused(code)),
                    Removal::Removed => json!({
                        "workspaceId": workspace.id,
                        "worktree": "absent",
                        "branch": "kept",
                        "leftWorktrees": left(workspace)?,
                    }),
                }
            }
            "workspace.left" => {
                let workspace = named(&arguments)?;
                json!({ "workspaceId": workspace.id, "leftWorktrees": left(workspace)? })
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

/// The workspace a command's arguments name.
fn named(arguments: &Map<String, Value>) -> Result<&'static Workspace, Failure> {
    let id = arguments.get("workspaceId").and_then(Value::as_str);
    WORKSPACES
        .iter()
        .find(|workspace| Some(workspace.id) == id)
        .ok_or(Failure::new(FailureCode::WorkspaceNotFound))
}

/// A command the core refused with `code`, as the core link carries it.
fn refused(code: &str) -> Failure {
    Failure {
        core_code: Some(code.to_owned()),
        ..Failure::new(FailureCode::ApplicationFailed)
    }
}

/// The folders the removal of `workspace` left, as `leftWorktrees` lists them.
fn left(workspace: &Workspace) -> Result<Value, Failure> {
    let folders = workspace.left.map_err(refused)?;
    let folders = folders
        .iter()
        .map(|path| json!({ "workspaceId": workspace.id, "path": path }));
    Ok(folders.collect())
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

/// Decodes the scripted providers: each reply starts a turn with the user's message and a
/// streaming agent message, each output line extends it, and the turn-end line completes it. A
/// stopped turn ends with the `turn_stopped` notice, as the Claude decoder's does.
#[derive(Default)]
pub struct ScriptDecoder {
    /// Bytes after the last complete line.
    partial: Vec<u8>,
    in_turn: bool,
    stopping: bool,
}

impl StreamDecoder for ScriptDecoder {
    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        let now = now_ms();
        self.in_turn = true;
        (
            format!("{text}\n").into_bytes(),
            vec![
                Decoded::Status(SessionEvent::TurnStarted),
                Decoded::Conversation(Input::Item {
                    content: Content::UserMessage {
                        text: text.to_owned(),
                        images: None,
                    },
                    created_at_ms: now,
                }),
                Decoded::Conversation(Input::Start {
                    content: Content::AgentMessage(String::new()),
                    created_at_ms: now,
                }),
            ],
        )
    }

    async fn output(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        self.partial.extend_from_slice(bytes);
        let Some(end) = self.partial.iter().rposition(|byte| *byte == b'\n') else {
            return Vec::new();
        };
        let complete: Vec<u8> = self.partial.drain(..=end).collect();
        let text = String::from_utf8_lossy(&complete);
        let mut decoded = Vec::new();
        for line in text.split_inclusive('\n') {
            if line.trim_end() == TURN_END {
                decoded.push(Decoded::Conversation(Input::Finish));
                if std::mem::take(&mut self.stopping) {
                    decoded.push(Decoded::Conversation(Input::Item {
                        content: Content::LervoNotice {
                            code: "turn_stopped".to_owned(),
                            parameters: Default::default(),
                        },
                        created_at_ms: now_ms(),
                    }));
                }
                self.in_turn = false;
                decoded.push(Decoded::Status(SessionEvent::TurnFinished));
            } else {
                decoded.push(Decoded::Conversation(Input::Delta(line.to_owned())));
            }
        }
        decoded
    }

    async fn interrupt(&mut self) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        if !self.in_turn {
            return Ok((Vec::new(), Vec::new()));
        }
        self.stopping = true;
        Ok((format!("{STOP_LINE}\n").into_bytes(), Vec::new()))
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_core_without_its_provider_refuses_every_open_as_the_lervo_core_does() {
        let missing = InterfaceCore::new(Provider::Missing);
        for workspace in &WORKSPACES {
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
    async fn a_removal_is_offered_and_answered_as_each_workspace_says() {
        let core = InterfaceCore::new(Provider::Present);
        let listed = core.command("workspace.list", Map::new()).await;
        let offered = listed.is_ok_and(|outcome| {
            outcome.result["commands"]
                .as_array()
                .is_some_and(|commands| commands.contains(&json!("workspace.retire")))
        });
        assert!(offered);
        for workspace in &WORKSPACES {
            let named = Map::from_iter([("workspaceId".to_owned(), json!(workspace.id))]);
            match (
                core.command("workspace.retire", named.clone()).await,
                workspace.removal,
            ) {
                (Err(failure), Removal::Refused(code)) => {
                    assert_eq!(failure.core_code.as_deref(), Some(code));
                }
                (Ok(outcome), Removal::Removed) => {
                    let path = outcome.result["leftWorktrees"][0]["path"].as_str();
                    assert_eq!(Ok(path), workspace.left);
                }
                _ => panic!("{} answered another way", workspace.id),
            }
            let read = core.command("workspace.left", named).await;
            let read = read.map(|outcome| outcome.result["leftWorktrees"].clone());
            match (read, workspace.left) {
                (Ok(folders), Ok(path)) => assert_eq!(folders[0]["path"].as_str(), path),
                (Err(failure), Err(code)) => {
                    assert_eq!(failure.core_code.as_deref(), Some(code));
                }
                _ => panic!("{} was read another way", workspace.id),
            }
        }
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
