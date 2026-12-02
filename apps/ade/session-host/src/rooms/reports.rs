//! What became of each delivered turn and of each message of the owner's, told to the core in order
//! (core link, "Turns the core starts"). One task reports, so an answer the core takes long over
//! holds up no delivery and no later report.

use std::sync::Arc;

use lervo_session_core::ports::{Core, TurnOutcome, TurnReport};
use tokio::sync::mpsc;

use super::{Room, RoomWork};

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
