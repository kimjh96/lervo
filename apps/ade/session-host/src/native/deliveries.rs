//! The delivered turns of a native session (Lervo ADE rooms, "The core link and the session
//! host"): the turns its own mentions set off, which go to the delivery worker, and the turns
//! delivered to it, which wait for its running turn. The session tells the worker of each
//! delivery it took and did not write, so the worker performs it when the core offers it again.

use std::time::Duration;

use lervo_session_core::ports::{DeliveredTurn, RoomDelivery, StreamDecoder};
use lervo_session_stream::StreamProcess;
use tokio::time::Instant;

use super::{Native, Outcome};
use crate::rooms::RoomWork;

/// How long the session waits before it asks an unanswering core again, at first and at most.
const FIRST_RETRY: Duration = Duration::from_secs(2);
const LONGEST_RETRY: Duration = Duration::from_secs(60);

/// When to ask a core that did not answer for a delivered turn again.
#[derive(Clone, Copy, Debug)]
pub(super) struct Retry {
    pub(super) at: Instant,
    wait: Duration,
}

impl Retry {
    /// Twice the last wait, up to the longest.
    fn after(last: Option<Self>) -> Self {
        let wait = last.map_or(FIRST_RETRY, |last| (last.wait * 2).min(LONGEST_RETRY));
        Self {
            at: Instant::now() + wait,
            wait,
        }
    }

    fn due(self) -> bool {
        Instant::now() >= self.at
    }
}

/// Whether a delivered turn reached the provider.
#[derive(PartialEq, Eq)]
pub(super) enum Written {
    Yes,
    No,
}

impl<D: StreamDecoder> Native<D> {
    /// Sends a turn one of this session's mentions set off to the delivery worker.
    pub(super) fn send_delivery(&self, delivery: RoomDelivery) {
        // The worker outlives every session; a host shutting down drops the turn.
        let _ = self.deliveries.send(RoomWork::Deliver(delivery));
    }

    /// Gives the session the oldest delivered turn once no turn runs. One at a time: the turn it
    /// starts holds the rest until it finishes. While the core does not answer, all of them wait,
    /// in order, and the session asks again later.
    pub(super) async fn deliver_waiting(&mut self, process: &mut StreamProcess) {
        while !self.in_turn && !self.retry.is_some_and(|retry| !retry.due()) {
            let Some((delivery_id, text)) = self.waiting.pop_front() else {
                return;
            };
            if self.deliver_turn(process, delivery_id, text).await == Written::Yes {
                // The turn counts as running from now, so a second delivery waits for it.
                self.in_turn = true;
            }
        }
    }

    /// Writes a delivered turn to the provider, or keeps it first in line when the core did not
    /// answer. A turn the core refused, or one whose write failed, is reported as not written, so
    /// the worker forgets the delivery and performs it when it is offered again.
    pub(super) async fn deliver_turn(
        &mut self,
        process: &mut StreamProcess,
        delivery_id: String,
        text: String,
    ) -> Written {
        match self.decoder.send_delivery(&text, &delivery_id).await {
            DeliveredTurn::Encoded(bytes, decoded) => {
                self.retry = None;
                if process.input(&bytes).await.is_err() {
                    self.unwritten(delivery_id);
                    return Written::No;
                }
                self.apply(decoded);
                Written::Yes
            }
            DeliveredTurn::Unanswered(shown) => {
                // The reason shows once for each outage, not at every try.
                if self.retry.is_none() {
                    self.apply(shown);
                }
                self.retry = Some(Retry::after(self.retry));
                self.waiting.push_front((delivery_id, text));
                Written::No
            }
            DeliveredTurn::Refused(shown) => {
                self.retry = None;
                self.apply(shown);
                self.unwritten(delivery_id);
                Written::No
            }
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
