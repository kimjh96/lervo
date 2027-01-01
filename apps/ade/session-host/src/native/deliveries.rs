//! The delivered turns of a native session (Lervo ADE rooms, "The core link and the session
//! host"): the turns its own mentions set off, which go to the delivery worker, and the turns
//! delivered to it, which wait for its running turn. The session tells the worker of each
//! delivery it took and did not write, so the worker performs it when the core offers it again.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use lervo_session_core::ports::{DeliveredTurn, RoomDelivery, StreamDecoder};
use lervo_session_core::transcript::{Content, Input};
use lervo_session_stream::StreamProcess;
use lervo_session_stream::family::Ended;

use super::{Native, Outcome};
use crate::clock::now_ms;
use crate::rooms::{OWNER_STOPPED, RoomWork};
use crate::session::Delivery;
use crate::turns::Phase;

/// Why a turn reached no provider, as the core hears it (core-link protocol, `delivery.returned`).
const TURN_REFUSED: &str = "turn_refused";
const TURN_NOT_SAVED: &str = "turn_not_saved";
/// The notices of a provider that was ended: with nothing else, with what it started, and with some
/// of that left.
const TURN_STOPPED: &str = "turn_stopped";
const STOPPED_WITH_WORK: &str = "stopped_with_work";
const STOPPED_WORK_LEFT: &str = "stopped_work_left";
/// The notice that turns wait here because the core does not answer.
const TURNS_WAITING: &str = "turns_waiting";
/// What takes that notice back; it shows nothing itself.
const TURNS_WAITING_OVER: &str = "turns_waiting_over";
/// Where the agent stopped, as the core marks transcripts; it shows nothing (pli_f6518b82).
pub(crate) const TURN_ENDED: &str = "turn_ended";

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
        self.return_stopped();
        while !self.in_turn && !self.outage.silent {
            if self.waiting.is_empty() || self.waits_to_renew() {
                return;
            }
            let Some(delivery) = self.waiting.pop_front() else {
                return;
            };
            if let Written::Yes = self.deliver_turn(process, delivery).await {
                // The turn counts as running from now, so a second delivery waits for it.
                self.set_turn(true);
            }
        }
    }

    /// Whether the session's turn runs, also for the core when it starts sending turns.
    pub(super) fn set_turn(&mut self, runs: bool) {
        // A turn that ran ends here, finished or with its provider, so the next message starts a
        // turn of its own instead of joining one that nothing will finish.
        let ended = self.in_turn && !runs;
        if ended {
            // A core process that ended mid-text never said the text's end. Left open, the text
            // would hold back every line that waits for it, and keep the session busy.
            let mut closed = self.transcript.apply(Input::Finish);
            self.flush(&mut closed);
            self.notice(TURN_ENDED);
        }
        self.in_turn = runs;
        if ended {
            self.renewal.turn_ended();
        }
        self.room.turns.runs(self.fanout.session().as_str(), runs);
        if ended {
            self.decoder.turn_ended();
        }
    }

    /// The turn counts as running before the core hears of it, so a core that asks what runs in
    /// between is told.
    pub(super) fn runs_ahead(&self) {
        self.room.turns.runs_ahead(self.fanout.session().as_str());
    }

    /// What starts the turn is being written to the provider.
    pub(super) fn writes(&self) {
        self.room.turns.writes(self.fanout.session().as_str());
    }

    /// The provider has the turn that was asked for.
    pub(super) fn given(&self) {
        self.room.turns.runs(self.fanout.session().as_str(), true);
    }

    /// What was to start a turn did not.
    pub(super) fn runs_after_all(&self) {
        let session = self.fanout.session().as_str();
        self.room.turns.runs(session, self.in_turn);
    }

    /// Whether the owner stopped the session and the core takes back what waits for it. A core
    /// that takes no turn back would lose them, so for it they stay.
    fn stopped(&self) -> bool {
        let session = self.fanout.session().as_str();
        self.decoder.takes_returns() && self.room.turns.is_stopped(session)
    }

    /// The owner pressed Stop: what waited would start the agent again as soon as its turn ends,
    /// so it goes back, also when the owner's next words lifted the stop before the session got here,
    /// and so does what comes until the owner writes here.
    pub(super) fn return_stopped(&mut self) {
        if !self.decoder.takes_returns() {
            return;
        }
        let (turns, session) = (&self.room.turns, self.fanout.session().as_str());
        let (stopped, waiting): (VecDeque<_>, _) = std::mem::take(&mut self.waiting)
            .into_iter()
            .partition(|turn| turns.stopped_since(session, turn.arrived));
        self.waiting = waiting;
        if stopped.is_empty() {
            return;
        }
        if self.waiting.is_empty() {
            self.core_answered();
        }
        for turn in stopped {
            self.unwritten(turn.delivery_id, OWNER_STOPPED);
        }
    }

    /// The owner pressed Stop while bytes went to the provider, and the stop may have been first.
    pub(super) async fn stop_again(&mut self) {
        let session = self.fanout.session().as_str();
        if self.room.turns.is_stopped(session) {
            self.brake.pull().await;
        }
    }

    /// Writes a delivered turn to the provider, or keeps it first in line when the core did not
    /// answer. A turn the core refused, or one whose write failed, is reported as not written, so
    /// the worker forgets the delivery and performs it when it is offered again.
    pub(super) async fn deliver_turn(
        &mut self,
        process: &mut StreamProcess,
        delivery: Delivery,
    ) -> Written {
        let Delivery {
            delivery_id,
            text,
            arrived,
        } = delivery;
        // Saved before the core hears of it and the provider gets it, so a turn that cannot be
        // saved is not one the core believes to run, and one that was cut off starts once (core
        // link, "Turns the core starts").
        let session = self.fanout.session().as_str().to_owned();
        let saves = self.decoder.takes_returns();
        let turns = Arc::clone(&self.room.turns);
        if saves && !turns.reached(&delivery_id, &session, Phase::Asking).await {
            self.unwritten(delivery_id, TURN_NOT_SAVED);
            return Written::No;
        }
        let since = self.brake.asked();
        self.runs_ahead();
        // A stop since it arrived, as during the save, found no turn to give up, also when later
        // words lifted it.
        if saves && turns.stopped_since(&session, arrived) {
            self.runs_after_all();
            self.unwritten(delivery_id, OWNER_STOPPED);
            return Written::No;
        }
        let brake = self.brake.clone();
        let turn = tokio::select! {
            biased;
            // First, so the core is not asked for a turn that was given up already.
            () = brake.abandoned(since) => {
                self.runs_after_all();
                self.unwritten(delivery_id, OWNER_STOPPED);
                return Written::No;
            }
            turn = self.decoder.send_delivery(&text, &delivery_id) => turn,
            _ = brake.forced() => {
                self.unwritten(delivery_id, OWNER_STOPPED);
                return Written::No;
            }
        };
        self.brake.arm(self.decoder.stop_input());
        if !matches!(turn, DeliveredTurn::Encoded(..)) {
            self.runs_after_all();
        }
        match turn {
            DeliveredTurn::Encoded(bytes, decoded) => {
                self.core_answered();
                if self.stopped() || (saves && self.stopping()) {
                    self.runs_after_all();
                    self.unwritten(delivery_id, OWNER_STOPPED);
                    return Written::No;
                }
                // From here nobody can tell whether the provider has it, until it is written.
                if saves && !turns.reached(&delivery_id, &session, Phase::Writing).await {
                    self.runs_after_all();
                    self.unwritten(delivery_id, TURN_NOT_SAVED);
                    return Written::No;
                }
                self.writes();
                let written = tokio::select! {
                    biased;
                    written = process.input(&bytes) => written.is_ok(),
                    _ = brake.forced() => false,
                };
                if !written {
                    self.runs_after_all();
                    self.too_late(Delivery {
                        delivery_id,
                        text,
                        arrived,
                    });
                    return Written::No;
                }
                self.given();
                self.stop_again().await;
                if saves {
                    turns.reached(&delivery_id, &session, Phase::Written).await;
                }
                self.apply(decoded);
                self.written(delivery_id, session);
                Written::Yes
            }
            DeliveredTurn::Unanswered(_) => {
                // It reached no provider, and it waits here in order.
                turns.settle(&delivery_id).await;
                if !self.outage.shown {
                    self.notice(TURNS_WAITING);
                }
                self.outage = Outage {
                    shown: true,
                    silent: true,
                };
                self.waiting.push_front(Delivery {
                    delivery_id,
                    text,
                    arrived,
                });
                Written::Waits
            }
            DeliveredTurn::Refused(shown) => {
                self.core_answered();
                self.apply(shown);
                self.unwritten(delivery_id, TURN_REFUSED);
                Written::No
            }
        }
    }

    /// The core answered, or nothing waits for it any more: the line that said so goes.
    pub(super) fn core_answered(&mut self) {
        if std::mem::take(&mut self.outage).shown {
            self.notice(TURNS_WAITING_OVER);
        }
    }

    pub(super) fn notice(&mut self, code: &str) {
        let content = Content::LervoNotice {
            code: code.to_owned(),
            parameters: BTreeMap::new(),
        };
        self.show_beside(content, now_ms());
    }

    /// Shows that the provider was ended because it did not stop. True when it was.
    pub(super) async fn show_forced(&mut self) -> bool {
        let Some(ended) = self.brake.outcome().await else {
            return false;
        };
        // Work the provider said it left running and nothing was found of may run on.
        let unseen = !ended.work && self.fanout.reports_background();
        self.notice(if ended.left || unseen {
            STOPPED_WORK_LEFT
        } else if ended.work {
            STOPPED_WITH_WORK
        } else {
            TURN_STOPPED
        });
        true
    }

    /// Lists with the session what outlived the end of its provider, or may have, when the session
    /// ended other than by a stop that ended a turn. A provider nothing could be looked at for may
    /// have left anything.
    pub(super) fn show_left(&mut self, ended: Option<Ended>) {
        let left = ended.is_none_or(|ended| {
            // Work the provider said it left running and nothing was found of may run on.
            ended.left || (!ended.work && self.fanout.reports_background())
        });
        if left {
            self.notice(STOPPED_WORK_LEFT);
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

    /// Reports the turns that waited for a running turn when the session ended: they reach no
    /// provider now.
    pub(super) fn drop_waiting(&mut self) {
        self.core_answered();
        for turn in std::mem::take(&mut self.waiting) {
            self.too_late(turn);
        }
    }

    /// A delivery to an ended session, or one that was cut off with its provider, is lost with it;
    /// the next offer joins the agent again.
    pub(super) fn too_late(&self, turn: Delivery) {
        self.room.ended_before(self.fanout.session().as_str(), turn);
    }
}
