//! Lines the core shows in a conversation without a session having written (core link, "Turns the
//! core starts"). The core says each once, so one whose conversation does not run is kept on disk.

use lervo_session_core::ports::{ConversationMode, ConversationNotice, Core};

use crate::host::Host;
use crate::messages;
use crate::session::{Command, SessionHandle};

impl From<ConversationNotice> for Command {
    fn from(notice: ConversationNotice) -> Self {
        Self::Notice {
            code: notice.code,
            parameters: notice.parameters,
            created_at_ms: Some(notice.created_at_ms),
        }
    }
}

impl<C: Core> Host<C> {
    /// Shows the line in its conversation, or keeps it until the conversation runs.
    pub(crate) async fn show_notice(&self, notice: ConversationNotice) {
        let handle = messages::identifier(&notice.session)
            .and_then(|session| self.registry().sessions.get(&session).cloned())
            .filter(|handle| handle.mode == ConversationMode::Native);
        if let Some(handle) = handle
            && handle.send(notice.clone().into()).await
        {
            return;
        }
        self.room.turns.keep_notice(notice).await;
    }

    /// Shows what was kept for a conversation that runs now.
    pub(crate) async fn show_kept(&self, session: &str, handle: &SessionHandle) {
        if handle.mode != ConversationMode::Native {
            return;
        }
        for notice in self.room.turns.kept_notices(session) {
            if !handle.send(notice.into()).await {
                return;
            }
        }
        self.room.turns.notices_shown(session).await;
    }
}
