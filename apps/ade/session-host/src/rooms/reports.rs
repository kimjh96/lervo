//! What became of each delivered turn, told to the core in order (core-link protocol, "Turns the
//! core starts"). One task reports, so an answer the core takes long over holds up no delivery.

use std::sync::Arc;

use lervo_session_core::ports::Core;
use tokio::sync::mpsc;

/// What became of a delivered turn, by its `deliveryId`.
pub(super) enum TurnReport {
    /// The provider has it, in this session.
    Written(String, String),
    /// It reached no provider, and why.
    Returned(String, String),
}

/// Where the delivery worker sends its reports. The task ends with it.
pub(super) struct Reports(mpsc::UnboundedSender<TurnReport>);

impl Reports {
    pub(super) fn new<C: Core>(core: Arc<C>) -> Self {
        let (sender, mut reports) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Some(report) = reports.recv().await {
                match report {
                    TurnReport::Written(delivery, session) => {
                        core.delivery_written(&delivery, &session).await;
                    }
                    TurnReport::Returned(delivery, code) => {
                        core.delivery_returned(&delivery, &code).await;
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
