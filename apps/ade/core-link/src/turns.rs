//! What the adapter does so a core can start turns on its own (core link, "Turns the core
//! starts"): it asks each resident process for them, and reports what became of each.

use lervo_session_core::ports::TurnOutcome;
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::json;

use crate::link::Route;
use crate::names::TURNS_WATCH;
use crate::{CLOSE_DEADLINE, CoreLink, DECODE_DEADLINE};

/// The running sessions `turns.watch` names.
const NAMED_RUNNING_TURNS: usize = 512;

/// The sessions as the request names them.
fn named(mut sessions: Vec<String>) -> Vec<String> {
    sessions.sort();
    sessions.dedup();
    sessions.truncate(NAMED_RUNNING_TURNS);
    sessions
}

impl CoreLink {
    /// Asks the resident process of `generation` to send its turns, when it advertised that it
    /// can: once per process and without holding up the answer that advertised it.
    pub(crate) fn watch_turns(&self, generation: u64) {
        if !self.advertised_by(generation, TURNS_WATCH) || !self.link.calls().ask(generation) {
            return;
        }
        let core = self.clone();
        tokio::spawn(async move {
            // Nothing is sent to a provider from here until the process has the lists.
            let calls = core.link.calls();
            let lists = calls.sending.write().await;
            let now = calls.running();
            let (running, unknown) = (named(now.turns), named(now.unknown));
            let request = json!({"kind": TURNS_WATCH, "running": running, "unknown": unknown});
            let asked = core
                .ask_on(request, CLOSE_DEADLINE, Some(generation), false)
                .await;
            drop(lists);
            let armed = matches!(asked, Ok((CoreLinkResponse::CoreResultResponse(_), _)));
            calls.answered(generation, armed);
        });
    }

    /// Sends a report only to the process that sends turns. False when none does or it did not
    /// answer. A process that knows no such turn has taken the report too: nothing is left to
    /// say to it.
    pub(crate) async fn send_turn_report(&self, delivery_id: &str, outcome: &TurnOutcome) -> bool {
        let Some(generation) = self.link.calls().armed() else {
            return false;
        };
        let (outcome, named, value) = match outcome {
            TurnOutcome::Written(session) => ("written", "sessionId", session),
            TurnOutcome::Returned(code) => ("returned", "code", code),
            TurnOutcome::Unknown(code) => ("unknown", "code", code),
        };
        let request = json!({
            "kind": "turns.report",
            "deliveryId": delivery_id,
            "outcome": outcome,
            named: value,
        });
        let route = Route::Only(generation);
        self.ask_along(request, DECODE_DEADLINE, route, false)
            .await
            .is_ok()
    }
}
