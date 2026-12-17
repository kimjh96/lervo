//! What a start does to the conversation index before the session runs: it carries the lane's
//! index from the session this one continues (ADR-0821), and reads the provider transcript a
//! native index is rebuilt from.

use lervo_session_core::ports::Core;
use lervo_session_core::transcript::{Content, Input};
use lervo_session_protocol::Identifier;

use crate::carried;
use crate::diagnostics::Field;
use crate::host::Host;

/// Transcript items in one `transcript.read` page.
const TRANSCRIPT_PAGE: u64 = 500;
/// A transcript larger than this is not read whole, and the index stays as it is.
const MAX_TRANSCRIPT_ITEMS: usize = 100_000;
const MAX_TRANSCRIPT_TEXT_BYTES: usize = 64 * 1024 * 1024;

impl<C: Core> Host<C> {
    /// Carries the index of the session `session` continues to it before either mode starts, so
    /// the lane's conversation follows it (ADR-0821). A failed carry leaves the earlier index for
    /// the next launch to carry, is recorded, and does not stop the start.
    pub(crate) async fn carry(&self, session: &Identifier, continues: String) {
        let (root, own) = (self.indexes.clone(), session.as_str().to_owned());
        let failure = match tokio::task::spawn_blocking(move || {
            carried::carry(&root, &own, &continues)
        })
        .await
        {
            Ok(Ok(())) => return,
            Ok(Err(error)) => error.to_string(),
            Err(_) => "task_failed".to_owned(),
        };
        // An index error's text starts with its code.
        let code = failure.split(':').next().unwrap_or_default();
        let fields = [
            ("session", Field::Code(session.as_str())),
            ("reason", Field::Code(code)),
        ];
        self.diagnostics.record("session.carry_failed", &fields);
    }

    /// The provider transcript of the workspace's session, read page by page, or `None` when it
    /// cannot be read whole within its bounds; the index then stays as it is.
    pub(crate) async fn transcript(&self, workspace: &str) -> Option<Vec<Input>> {
        let mut items = Vec::new();
        let mut bytes = 0;
        loop {
            let page = self
                .core
                .transcript(workspace, items.len() as u64, TRANSCRIPT_PAGE)
                .await
                .ok()?;
            let ended = page.complete || page.items.is_empty();
            for item in page.items {
                bytes += text_bytes(&item);
                items.push(item);
            }
            if items.len() > MAX_TRANSCRIPT_ITEMS || bytes > MAX_TRANSCRIPT_TEXT_BYTES {
                return None;
            }
            if ended {
                return Some(items);
            }
        }
    }
}

fn text_bytes(input: &Input) -> usize {
    match input {
        Input::Item {
            content:
                Content::UserMessage { text, .. }
                | Content::AgentMessage(text)
                | Content::Question { text, .. },
            ..
        } => text.len(),
        _ => 0,
    }
}
