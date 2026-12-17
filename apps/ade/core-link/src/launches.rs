//! What the two requests that answer a launch, `core.open` and `room.join`, say about this
//! session host, for only the resident process that reads it.
//!
//! The session host carries an earlier session's conversation index to the session that
//! `continues` it, so it says `carriesContinues` and the core may start a session past the
//! transcript bound (ADR-0821). A core that did not list `session.continues` refuses the
//! argument, and a core that listed it never starts such a session without it.

use lervo_session_core::ports::{ConversationMode, Failure, FailureCode, Launch, RUNNING_SESSIONS};
use serde_json::{Map, Value, json};

use crate::link::{LinkError, Route};
use crate::names::{ROOM_RUNNING, SESSION_CONTINUES};
use crate::{COMMAND_DEADLINE, CoreLink, failures, outcome};

/// `core.open`'s and `room.join`'s argument that says this host carries the conversation.
const CARRIES_CONTINUES: &str = "carriesContinues";

impl CoreLink {
    /// `room.join`'s arguments for the process that advertised it, whose commands the record
    /// describes when the join is built: the running sessions only for one that reads
    /// `room.running`, and `carriesContinues` only for one that reads `session.continues`.
    pub(crate) fn joining(&self, arguments: &mut Map<String, Value>) {
        if self.advertiser_of(ROOM_RUNNING).is_none() {
            arguments.remove(RUNNING_SESSIONS);
        }
        if self.advertiser_of(SESSION_CONTINUES).is_some() {
            arguments.insert(CARRIES_CONTINUES.to_owned(), Value::Bool(true));
        } else {
            arguments.remove(CARRIES_CONTINUES);
        }
    }

    /// Opens the workspace's session. Only the process running now, when it advertised
    /// `session.continues`, hears `carriesContinues`; any other open goes to the current
    /// process as before, starting one when none runs. When the advertising process is replaced
    /// before the request is written, the process running now is asked once more, so its
    /// successor gets the open it reads.
    pub(crate) async fn open_workspace(
        &self,
        workspace_id: &str,
        mode: Option<ConversationMode>,
    ) -> Result<Launch, Failure> {
        let mut repeated = false;
        loop {
            let carrying = self
                .current_advertiser_of(SESSION_CONTINUES, COMMAND_DEADLINE)
                .await;
            let mut request = json!({"kind": "core.open", "workspaceId": workspace_id});
            if let Some(mode) = mode {
                request["mode"] = Value::from(mode.code());
            }
            if carrying.is_some() {
                request[CARRIES_CONTINUES] = Value::Bool(true);
            }
            let route = carrying.map_or(Route::Current, Route::Only);
            match self
                .ask_along(request, COMMAND_DEADLINE, route, false)
                .await
            {
                Err(LinkError::Replaced) if !repeated => repeated = true,
                Err(error) => return Err(failures::from_link(&error)),
                Ok((response, _)) => {
                    return outcome(response)?
                        .launch
                        .ok_or_else(|| Failure::new(FailureCode::ApplicationFailed));
                }
            }
        }
    }
}
