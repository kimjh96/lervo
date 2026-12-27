//! The changes the scripted core refuses, each with a code the Lervo core answers that command
//! with, so every place that shows a failure can be seen in the real window.

use lervo_session_core::ports::Failure;
use serde_json::{Map, Value, json};

use crate::core::refused;
use crate::team::LIST_AGENTS;
use crate::workspaces::SECOND_PROJECT;

/// Whether the scripted core offers the changes a person makes in the sidebar, the sheets, and the
/// header. The Lervo core offers them and makes them; the scripted core changes nothing.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Changes {
    #[default]
    NotOffered,
    Refused,
}

/// Every command that names a project reads the registry first, so each can answer this one.
const REGISTRY_PATH: &str = "repository_registry_path_invalid";
/// Each refused change and its code.
const REFUSALS: [(&str, &str); 5] = [
    ("agent.hire", REGISTRY_PATH),
    ("agent.rename", REGISTRY_PATH),
    ("agent.status", REGISTRY_PATH),
    ("project.rename", REGISTRY_PATH),
    ("workspace.rename", "hosted_launches_unreadable"),
];
const ATTENTION: &str = "attention.read";
/// The checks of `attention.read` that did not finish, by the longest of their codes.
const UNREAD: [&str; 2] = ["conversation_cleanup_degraded", "agent_memory_unattributed"];

impl Changes {
    /// The commands a core advertises because of them.
    pub fn commands(self) -> Vec<&'static str> {
        match self {
            Self::NotOffered => Vec::new(),
            Self::Refused => REFUSALS
                .iter()
                .map(|(command, _)| *command)
                .chain([ATTENTION])
                .collect(),
        }
    }

    /// What it answers `command`, or none when the rest of the core answers it. The team of the
    /// second project cannot be read, so its sidebar says so.
    pub fn answer(
        self,
        command: &str,
        arguments: &Map<String, Value>,
    ) -> Option<Result<Value, Failure>> {
        if self == Self::NotOffered {
            return None;
        }
        match command {
            ATTENTION => Some(Ok(json!({ "items": [], "unread": UNREAD }))),
            LIST_AGENTS => (arguments.get("projectId") == Some(&json!(SECOND_PROJECT)))
                .then(|| Err(refused(REGISTRY_PATH))),
            _ => REFUSALS
                .iter()
                .find(|(change, _)| *change == command)
                .map(|(_, code)| Err(refused(code))),
        }
    }
}

#[cfg(test)]
#[path = "../../tests/unit/interface/refusals.rs"]
mod tests;
