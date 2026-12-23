//! What became of the conversation: each change goes to the index and to the subscribers.

use lervo_session_core::paging::item_id;
use lervo_session_core::ports::StreamDecoder;
use lervo_session_core::transcript::{Change, coalesce};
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
