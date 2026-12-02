//! What the adapter does so a core can start turns on its own (core-link protocol, "Turns the
//! core starts"): it asks each resident process for them, and reports what became of each.

use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Value, json};

use crate::advertised::Ask;
use crate::link::{LinkError, Route};
use crate::names::DELIVERIES_WATCH;
use crate::{CLOSE_DEADLINE, COMMAND_DEADLINE, CoreLink};

impl CoreLink {
    /// Asks the resident process of `generation` to send its turns, when it advertised that it
    /// can: once per process and without holding up the answer that advertised it.
    pub(crate) fn watch_deliveries(&self, generation: u64) {
        if !self.advertised_by(generation, DELIVERIES_WATCH) || !self.link.calls().ask(generation) {
            return;
        }
        let core = self.clone();
        tokio::spawn(async move {
            let request = json!({"kind": DELIVERIES_WATCH});
            let asked = core
                .ask_on(request, COMMAND_DEADLINE, Some(generation), false)
                .await;
            let armed = matches!(asked, Ok((CoreLinkResponse::CoreResultResponse(_), _)));
            core.link.calls().answered(generation, armed);
        });
    }

    /// Whether the resident process running now takes back a turn that reached no provider.
    pub fn takes_returns(&self) -> bool {
        self.advertiser_of(DELIVERIES_WATCH).is_some()
    }

    /// Reports that the owner pressed Stop in the session.
    pub async fn owner_stopped(&self, session_id: &str) {
        self.report_turn(json!({"kind": "session.stopped", "sessionId": session_id}))
            .await;
    }

    pub(crate) async fn report_written(&self, delivery_id: &str, session_id: &str) {
        let kind = "delivery.written";
        self.report_turn(json!({"kind": kind, "deliveryId": delivery_id, "sessionId": session_id}))
            .await;
    }

    pub(crate) async fn report_returned(&self, delivery_id: &str, code: &str) {
        let kind = "delivery.returned";
        self.report_turn(json!({"kind": kind, "deliveryId": delivery_id, "code": code}))
            .await;
    }

    /// Sends a report only to the resident process that advertised `deliveries.watch`; an older
    /// one ends the link on a request it cannot validate. A report the process never took needs
    /// no repeat: the next one sends every turn again that was never reported as written.
    async fn report_turn(&self, request: Value) {
        for _ in 0..2 {
            let _ = self.learn_current(CLOSE_DEADLINE, Ask::Once).await;
            let Some(generation) = self.advertiser_of(DELIVERIES_WATCH) else {
                return;
            };
            let route = Route::Only(generation);
            match self
                .ask_along(request.clone(), CLOSE_DEADLINE, route, false)
                .await
            {
                Err(LinkError::Replaced) => {}
                _ => return,
            }
        }
    }
}
