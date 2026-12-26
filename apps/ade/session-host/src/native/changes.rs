//! What became of the conversation: each change goes to the index and to the subscribers.

use lervo_session_core::paging::item_id;
use lervo_session_core::ports::StreamDecoder;
use lervo_session_core::transcript::{Change, Content, coalesce};
use lervo_session_protocol::codec::encode;

use super::Native;
use crate::items::to_wire;
use crate::messages;

impl<D: StreamDecoder> Native<D> {
    /// Shows what `pending` holds, with its deltas merged.
    pub(super) fn flush(&mut self, pending: &mut Vec<Change>) {
        for change in coalesce(std::mem::take(pending)) {
            self.change(change);
        }
    }

    /// Shows an item of the session host's own, which the provider did not say, without cutting a
    /// text that streams.
    pub(super) fn show_beside(&mut self, content: Content, created_at_ms: u64) {
        let mut changes = self.transcript.add_beside(content, created_at_ms);
        self.flush(&mut changes);
    }

    fn change(&mut self, change: Change) {
        let message = match change {
            Change::Appended(item) | Change::Completed(item) => {
                let Some(wire) = to_wire(&item) else {
                    self.index.damage();
                    return;
                };
                if !item.streaming {
                    match encode(&wire) {
                        Ok(record) => self.index.append(item.position, record),
                        Err(_) => self.index.damage(),
                    }
                }
                let sequence = self.fanout.next_sequence();
                messages::appended(self.fanout.session(), sequence, vec![wire])
            }
            Change::Delta { position, text } => {
                let sequence = self.fanout.next_sequence();
                let Some(message) =
                    messages::delta(self.fanout.session(), sequence, &item_id(position), &text)
                else {
                    return;
                };
                message
            }
        };
        self.fanout.broadcast(&message);
    }
}
