//! The scripted core's four workspaces, and what each answers when it is removed.

use lervo_session_core::ports::ConversationMode;
use serde_json::{Value, json};

/// The session whose index holds the seeded conversation.
pub const HISTORY_SESSION: &str = "ses_history";
/// The session whose provider streams.
pub const STREAM_SESSION: &str = "ses_stream";
/// The session of the second project's workspace.
pub const DEPLOY_SESSION: &str = "ses_deploy";
/// The project the scripted core lists first.
pub const FIRST_PROJECT: &str = "prj_interface_lervo";
/// The project it lists second.
pub const SECOND_PROJECT: &str = "prj_interface_shiflo";

/// What the scripted core answers when a workspace is removed, with the Lervo core's own codes.
/// It removes nothing itself, so its list stays the same after every answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Removal {
    /// The refusal's code: `workspace_holds_only_copy` for a folder that may hold an only copy
    /// (ADR-0867), `worktrees_unreadable` when its folders could not be read,
    /// `workspace_partly_removed` when something stopped it on the way (ADR-0884), and
    /// `work_not_handed_on` when it was removed but its work was not handed on.
    Refused(&'static str),
    /// It is removed, and its answer names the folder Lervo left (ADR-0884).
    Removed,
}

/// The folder a removal left, if any, or the code of a read that failed.
pub type Left = Result<Option<&'static str>, &'static str>;

pub struct Workspace {
    pub id: &'static str,
    pub session: &'static str,
    pub repository: &'static str,
    pub project: &'static str,
    pub branch: &'static str,
    pub title: &'static str,
    pub mode: ConversationMode,
    /// What each removal in turn answers; the last answer repeats.
    pub removals: &'static [Removal],
    /// What each `workspace.left` in turn answers after a removal, and the last again: the folder
    /// that stays, or the code of the read's own failure, after which what was left is unknown.
    pub left: &'static [Left],
}

impl Workspace {
    /// How `workspace.list` answers it, last opened in `mode` and led by `lead`.
    pub fn listed(&self, mode: ConversationMode, lead: Option<&str>) -> Value {
        let mut listed = json!({
            "workspaceId": self.id,
            "projectId": self.project,
            "repositoryName": self.repository,
            "branch": self.branch,
            "title": self.title,
            "provider": "claude",
            "conversationMode": mode.code(),
            "sessionId": self.session,
            "preparedAt": "2026-11-23T00:00:00.000Z",
        });
        // A core without a team names no agent, as the measurements' listing always did.
        if let Some(lead) = lead {
            listed["agentId"] = json!(lead);
        }
        listed
    }
}

pub static WORKSPACES: [Workspace; 4] = [
    Workspace {
        id: "wks_history",
        session: HISTORY_SESSION,
        repository: "lervo",
        project: FIRST_PROJECT,
        branch: "desktop-design",
        title: "Design the desktop app",
        mode: ConversationMode::Native,
        removals: &[Removal::Refused("workspace_holds_only_copy")],
        left: &[Ok(None)],
    },
    Workspace {
        id: "wks_stream",
        session: STREAM_SESSION,
        repository: "lervo",
        project: FIRST_PROJECT,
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
        project: FIRST_PROJECT,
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
        session: DEPLOY_SESSION,
        repository: "shiflo",
        project: SECOND_PROJECT,
        branch: "deploy-checks",
        title: "Tidy the deploy checks",
        mode: ConversationMode::Native,
        removals: &[Removal::Removed],
        left: &[Ok(Some("/Users/lervo/worktrees/shiflo/deploy-checks"))],
    },
];
