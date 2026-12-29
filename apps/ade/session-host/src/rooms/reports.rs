//! What became of each delivered turn and of each message of the owner's, told to the core in order
//! (core link, "Turns the core starts"). One task reports, so an answer the core takes long over
//! holds up no delivery and no later report.

use std::sync::Arc;

use lervo_session_core::ports::{Core, TurnOutcome, TurnReport};
use tokio::sync::mpsc;

use super::{Room, RoomWork};
use crate::host::Host;
use crate::session::Delivery;
use crate::turns::{Entry, Phase};

/// Why a turn goes back while the owner stopped its agent.
pub(crate) const OWNER_STOPPED: &str = "owner_stopped";
/// Why a turn came back whose session ended first.
pub(crate) const SESSION_ENDED: &str = "session_ended";
/// Why nobody can tell whether a turn was written: the session host ended in between.
const CUT_OFF: &str = "cut_off";

/// Why a message goes back: it reached no provider.
pub(crate) const NOT_WRITTEN: &str = "message_not_written";
/// How the number of a message of the owner's starts; a turn's never does.
pub(crate) const MESSAGE: &str = "msg_";

/// What the core hears of a turn or message it may not have heard about.
pub(super) fn report_of(entry: &Entry) -> TurnReport {
    let outcome = match entry.phase {
        Phase::Written => TurnOutcome::Written,
        Phase::Returned => TurnOutcome::Returned(NOT_WRITTEN.to_owned()),
        // Nothing else is left unheard.
        Phase::CutOff | Phase::Asking | Phase::Writing => TurnOutcome::Unknown(CUT_OFF.to_owned()),
    };
    let names = outcome == TurnOutcome::Written || entry.id.starts_with(MESSAGE);
    TurnReport {
        id: entry.id.clone(),
        session: names.then(|| entry.session.clone()),
        outcome,
    }
}

/// A turn that reached no provider, and why.
pub(super) fn returned(id: String, code: String) -> TurnReport {
    TurnReport {
        id,
        session: None,
        outcome: TurnOutcome::Returned(code),
    }
}

impl Room {
    /// Tells the delivery worker that `session` ended with `turn` unwritten. A stop since the turn
    /// arrived holds for it here as well, or the core would offer it again once the owner's next
    /// words lifted that stop.
    pub(crate) fn ended_before(&self, session: &str, turn: Delivery) {
        let stopped = self.turns.stopped_since(session, turn.arrived);
        let code = if stopped {
            OWNER_STOPPED
        } else {
            SESSION_ENDED
        };
        // The worker outlives every session; a host shutting down drops the note.
        let _ = self.work.send(RoomWork::Unwritten {
            delivery_id: turn.delivery_id,
            code: code.to_owned(),
        });
    }
}

impl<C: Core> Host<C> {
    /// What the core may not have heard of the owner's messages.
    pub(super) fn unheard_messages(&self) -> Vec<TurnReport> {
        let unheard = self.room.turns.unheard();
        let messages = unheard.iter().filter(|entry| entry.id.starts_with(MESSAGE));
        messages.map(report_of).collect()
    }
}

/// Where the delivery worker sends its reports. The task ends with it.
pub(super) struct Reports(mpsc::UnboundedSender<TurnReport>);

impl Reports {
    /// Reports to `core`, and forgets each turn it heard about. A report it did not take stays on
    /// disk and is made again once a core watches. A returned turn reached no provider, so it is
    /// forgotten at once: the next core offers it again. A returned message is not offered again,
    /// so it stays until the core heard of it.
    pub(super) fn new<C: Core>(core: Arc<C>, room: Room) -> Self {
        let (sender, mut reports) = mpsc::unbounded_channel::<TurnReport>();
        tokio::spawn(async move {
            while let Some(report) = reports.recv().await {
                if matches!(report.outcome, TurnOutcome::Returned(_)) && report.session.is_none() {
                    room.turns.settle(&report.id).await;
                }
                let (core, room) = (Arc::clone(&core), room.clone());
                let mut telling = Box::pin(async move {
                    if !core.report_turn(&report).await {
                        return;
                    }
                    room.turns.settle(&report.id).await;
                    if matches!(report.outcome, TurnOutcome::Unknown(_)) {
                        let _ = room.work.send(RoomWork::Settled(report.id));
                    }
                });
                // The first poll sends it, so the next report follows it while the core is slow.
                tokio::select! {
                    biased;
                    () = &mut telling => {}
                    () = std::future::ready(()) => {
                        tokio::spawn(telling);
                    }
                }
            }
        });
        Self(sender)
    }

    /// Queues one report. Each delivery the worker handles queues at most two.
    pub(super) fn send(&self, report: TurnReport) {
        let _ = self.0.send(report);
    }
}
