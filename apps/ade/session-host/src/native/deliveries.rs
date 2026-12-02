//! The delivered turns of a native session (Lervo ADE rooms, "The core link and the session
//! host"): the turns its own mentions set off, which go to the delivery worker, and the turns
//! delivered to it, which wait for its running turn. The session tells the worker of each
//! delivery it took and did not write, so the worker performs it when the core offers it again.

use std::collections::BTreeMap;

use lervo_session_core::ports::{Decoded, DeliveredTurn, RoomDelivery, StreamDecoder};
use lervo_session_core::transcript::{Content, Input};
use lervo_session_stream::StreamProcess;

use super::{Native, Outcome, now_ms};
use crate::rooms::{OWNER_STOPPED, RoomWork};

/// Why a turn reached no provider, as the core hears it (core-link protocol, `delivery.returned`).
const SESSION_ENDED: &str = "session_ended";
const TURN_REFUSED: &str = "turn_refused";
const TURN_NOT_SAVED: &str = "turn_not_saved";
/// The notice that the agent is stopped and the core has not saved it yet.
const STOP_UNSAVED: &str = "stop_unsaved";

/// Whether a delivered turn reached the provider.
pub(super) enum Written {
    Yes,
    No,
    /// It waits, first in line, until the core answers.
    Waits,
}

/// The core that did not answer for the first waiting turn.
#[derive(Default)]
pub(super) struct Outage {
    /// The reason is already shown.
    shown: bool,
    /// Nothing says yet that the core answers again.
    silent: bool,
}

impl Outage {
    /// The core answers again, as far as anyone can tell, so the waiting turns may be tried.
    pub(super) fn over(&mut self) {
        self.silent = false;
    }
}

impl<D: StreamDecoder> Native<D> {
    /// Sends a turn one of this session's mentions set off to the delivery worker.
    pub(super) fn send_delivery(&self, delivery: RoomDelivery) {
        // The worker outlives every session; a host shutting down drops the turn.
        let _ = self.room.work.send(RoomWork::Deliver(delivery));
    }

    /// Gives the session the oldest delivered turn once no turn runs. One at a time: the turn it
    /// starts holds the rest until it finishes. While the core does not answer, all of them wait,
    /// in order, until something says that it does: a resident process that starts, or a turn
    /// that finishes. Nothing asks meanwhile.
    pub(super) async fn deliver_waiting(&mut self, process: &mut StreamProcess) {
        while !self.in_turn && !self.outage.silent {
            let Some((delivery_id, text)) = self.waiting.pop_front() else {
                return;
            };
            if let Written::Yes = self.deliver_turn(process, delivery_id, text).await {
                // The turn counts as running from now, so a second delivery waits for it.
                self.set_turn(true);
            }
        }
    }

    /// Whether the session's turn runs, also for the core when it starts sending turns.
    pub(super) fn set_turn(&mut self, runs: bool) {
        self.in_turn = runs;
        self.room.turns.runs(self.fanout.session().as_str(), runs);
    }

    /// The turn counts as running before the core hears of it, so a core that asks what runs in
    /// between is told.
    pub(super) fn runs_ahead(&self) {
        self.room.turns.runs(self.fanout.session().as_str(), true);
    }

    /// What was to start a turn did not.
    pub(super) fn runs_after_all(&self) {
        let session = self.fanout.session().as_str();
        self.room.turns.runs(session, self.in_turn);
    }

    /// Takes a turn delivered to this session. While the owner stopped the agent, it goes back.
    pub(super) async fn take_delivery(
        &mut self,
        process: &mut StreamProcess,
        delivery_id: String,
        text: String,
    ) {
        let stopped = self.room.turns.is_stopped(self.fanout.session().as_str());
        if stopped && self.decoder.takes_returns() {
            self.unwritten(delivery_id, OWNER_STOPPED);
            return;
        }
        self.waiting.push_back((delivery_id, text));
        self.deliver_waiting(process).await;
    }

    /// The owner pressed Stop: what waited would start the agent again as soon as its turn ends,
    /// so it goes back, and so does what comes until the owner writes here. A core that takes no
    /// turn back would lose them, so for it they stay. The core hears of the stop before the
    /// provider does and before the owner's next words. A stop it did not save is kept and told
    /// to the next one, and the conversation says so.
    pub(super) async fn stop_for_owner(&mut self) {
        let session = self.fanout.session().as_str().to_owned();
        self.room.turns.stopped(&session, true).await;
        if self.decoder.owner_stopped().await {
            self.room.turns.stop_saved(&session).await;
        } else {
            self.apply(vec![Decoded::Conversation(Input::Item {
                content: Content::LervoNotice {
                    code: STOP_UNSAVED.to_owned(),
                    parameters: BTreeMap::new(),
                },
                created_at_ms: now_ms(),
            })]);
        }
        if self.decoder.takes_returns() {
            self.return_waiting(OWNER_STOPPED);
        }
    }

    /// The owner wrote here, so the agent may go on.
    pub(super) async fn go_on_for_owner(&mut self) {
        let session = self.fanout.session().as_str();
        self.room.turns.stopped(session, false).await;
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
        self.runs_ahead();
        let turn = self.decoder.send_delivery(&text, &delivery_id).await;
        if !matches!(turn, DeliveredTurn::Encoded(..)) {
            self.runs_after_all();
        }
        match turn {
            DeliveredTurn::Encoded(bytes, decoded) => {
                self.outage = Outage::default();
                // Saved before it is written, so a session host cut off in between does not start
                // the turn twice (core link, "Turns the core starts").
                let session = self.fanout.session().as_str().to_owned();
                let saves = self.decoder.takes_returns();
                if saves && !self.room.turns.begin(&delivery_id, &session).await {
                    self.unwritten(delivery_id, TURN_NOT_SAVED);
                    return Written::No;
                }
                if process.input(&bytes).await.is_err() {
                    self.unwritten(delivery_id, SESSION_ENDED);
                    return Written::No;
                }
                if saves {
                    self.room.turns.wrote(&delivery_id, &session).await;
                }
                self.apply(decoded);
                self.written(delivery_id, session);
                Written::Yes
            }
            DeliveredTurn::Unanswered(shown) => {
                // The reason shows once for each outage, not at every try.
                if !self.outage.shown {
                    self.apply(shown);
                }
                self.outage = Outage {
                    shown: true,
                    silent: true,
                };
                self.waiting.push_front((delivery_id, text));
                Written::Waits
            }
            DeliveredTurn::Refused(shown) => {
                self.outage = Outage::default();
                self.apply(shown);
                self.unwritten(delivery_id, TURN_REFUSED);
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
            .room
            .work
            .send(RoomWork::FirstTurn { session, outcome });
    }

    /// Tells the delivery worker that this session took the delivery and did not write it, and
    /// why, so the worker performs it when the core offers it again.
    fn unwritten(&self, delivery_id: String, code: &str) {
        let code = code.to_owned();
        // The worker outlives every session; a host shutting down drops the note.
        let _ = self
            .room
            .work
            .send(RoomWork::Unwritten { delivery_id, code });
    }

    /// Tells the delivery worker that the provider has the turn.
    fn written(&self, delivery_id: String, session: String) {
        let _ = self.room.work.send(RoomWork::Written {
            delivery_id,
            session,
        });
    }

    fn return_waiting(&mut self, code: &str) {
        for (delivery_id, _) in std::mem::take(&mut self.waiting) {
            self.unwritten(delivery_id, code);
        }
    }

    /// Reports the turns that waited for a running turn when the session ended: they reach no
    /// provider now.
    pub(super) fn drop_waiting(&mut self) {
        self.return_waiting(SESSION_ENDED);
    }

    /// A delivery to an ended session is lost with it; the next offer joins the agent again.
    pub(super) fn too_late(&self, delivery_id: String) {
        self.unwritten(delivery_id, SESSION_ENDED);
    }
}
