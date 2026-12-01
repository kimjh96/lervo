//! The delivered turns of a native session (Lervo ADE rooms, "The core link and the session
//! host"): the turns its own mentions set off, which go to the delivery worker, and the turns
//! delivered to it, which wait for its running turn. The session tells the worker of each
//! delivery it took and did not write, so the worker performs it when the core offers it again.

use lervo_session_core::ports::{RoomDelivery, StreamDecoder};
use lervo_session_stream::StreamProcess;

use super::{Native, Outcome};
use crate::rooms::RoomWork;

impl<D: StreamDecoder> Native<D> {
    /// Sends a turn one of this session's mentions set off to the delivery worker.
    pub(super) fn send_delivery(&self, delivery: RoomDelivery) {
        // The worker outlives every session; a host shutting down drops the turn.
        let _ = self.deliveries.send(RoomWork::Deliver(delivery));
    }

    /// Gives the session the oldest delivered turn once no turn runs. One at a time: the turn it
    /// starts holds the rest until it finishes.
    pub(super) async fn deliver_waiting(&mut self, process: &mut StreamProcess) {
        if self.in_turn {
            return;
        }
        let Some((delivery_id, text)) = self.waiting.pop_front() else {
            return;
        };
        let (bytes, decoded) = self.decoder.send_delivery(&text, &delivery_id).await;
        if process.input(&bytes).await.is_ok() {
            // The turn counts as running from now, so a second delivery waits for it.
            self.in_turn = true;
            self.apply(decoded);
        } else {
            self.unwritten(delivery_id);
        }
    }

    /// Tells the delivery worker how the run's first finished turn went, so that a session
    /// failing at start shows in the conversation that mentioned it and its deliveries stop
    /// being retried after repeated failures.
    pub(super) fn first_turn_ended(&self, outcome: Outcome) {
        let session = self.fanout.session().as_str().to_owned();
        // The worker outlives every session; a host shutting down drops the report.
        let _ = self
            .deliveries
            .send(RoomWork::FirstTurn { session, outcome });
    }

    /// Tells the delivery worker that this session took the delivery and did not write it, so
    /// the worker performs it when the core offers it again.
    pub(super) fn unwritten(&self, delivery_id: String) {
        // The worker outlives every session; a host shutting down drops the note.
        let _ = self.deliveries.send(RoomWork::Unwritten(delivery_id));
    }

    /// Reports the turns that waited for a running turn when the session ended: they reach no
    /// provider now.
    pub(super) fn drop_waiting(&mut self) {
        for (delivery_id, _) in std::mem::take(&mut self.waiting) {
            self.unwritten(delivery_id);
        }
    }
}
