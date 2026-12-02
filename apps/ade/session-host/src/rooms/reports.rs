//! What became of each delivered turn, told to the core in order (core link, "Turns the core
//! starts"). One task reports, so an answer the core takes long over holds up no delivery.

use std::sync::Arc;

use lervo_session_core::ports::{Core, TurnOutcome};
use tokio::sync::mpsc;

use super::{Room, RoomWork};

/// Where the delivery worker sends its reports. The task ends with it.
pub(super) struct Reports(mpsc::UnboundedSender<(String, TurnOutcome)>);

impl Reports {
    /// Reports to `core`, and forgets each turn it heard about. A report it did not take stays on
    /// disk and is made again once a core watches. A returned turn reached no provider, so it is
    /// forgotten at once: the next core offers it again.
    pub(super) fn new<C: Core>(core: Arc<C>, room: Room) -> Self {
        let (sender, mut reports) = mpsc::unbounded_channel::<(String, TurnOutcome)>();
        tokio::spawn(async move {
            while let Some((delivery, outcome)) = reports.recv().await {
                if matches!(outcome, TurnOutcome::Returned(_)) {
                    room.turns.settle(&delivery).await;
                }
                if !core.report_turn(&delivery, &outcome).await {
                    continue;
                }
                room.turns.settle(&delivery).await;
                if matches!(outcome, TurnOutcome::Unknown(_)) {
                    let _ = room.work.send(RoomWork::Settled(delivery));
                }
            }
        });
        Self(sender)
    }

    /// Queues one report. Each delivery the worker handles queues at most two.
    pub(super) fn send(&self, delivery: String, outcome: TurnOutcome) {
        let _ = self.0.send((delivery, outcome));
    }
}
