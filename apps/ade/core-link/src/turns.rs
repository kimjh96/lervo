//! What the adapter does so a core can start turns on its own (core link, "Turns the core
//! starts"): it asks each resident process for them, and reports what became of each.

use lervo_session_core::ports::{CoreCall, StopHeard, TurnOutcome};
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::json;

use crate::link::Route;
use crate::names::{SESSION_STOPPED, TURNS_WATCH};
use crate::queued::queue;
use crate::{COMMAND_DEADLINE, CoreLink, DECODE_DEADLINE};

/// The running sessions `turns.watch` names.
const NAMED_RUNNING_TURNS: usize = 512;

/// The sessions as the request names them.
fn named(mut sessions: Vec<String>) -> Vec<String> {
    sessions.sort();
    sessions.dedup();
    sessions.truncate(NAMED_RUNNING_TURNS);
    sessions
}

/// The unsaved stops told to a process at once; its queue holds them with room to spare. The
/// session host itself starts nothing for the rest.
const NAMED_UNSAVED_STOPS: usize = 128;

impl CoreLink {
    /// Asks the resident process of `generation` to send its turns, when it advertised that it
    /// can: once per process and without holding up the answer that advertised it.
    pub(crate) fn watch_turns(&self, generation: u64) {
        if !self.advertised_by(generation, TURNS_WATCH) || !self.link.calls().ask(generation) {
            return;
        }
        let core = self.clone();
        tokio::spawn(async move {
            // Nothing is sent to a provider from here until the lists are queued.
            let calls = core.link.calls();
            let lists = calls.sending.write().await;
            let now = calls.running();
            // Before anything else, so the process starts nothing for an agent the owner stopped.
            let mut stops = Vec::new();
            for session in named(now.unsaved_stops)
                .into_iter()
                .take(NAMED_UNSAVED_STOPS)
            {
                let (core, told) = (core.clone(), session.clone());
                let asked = async move { core.ask_to_save_stop(&told, generation).await };
                stops.push((session, queue(asked).await));
            }
            let (running, unknown) = (named(now.turns), named(now.unknown));
            let request = json!({"kind": TURNS_WATCH, "running": running, "unknown": unknown});
            let asking = core.clone();
            let asked = queue(async move {
                asking
                    .ask_on(request, COMMAND_DEADLINE, Some(generation), false)
                    .await
            })
            .await;
            drop(lists);
            for (session, heard) in stops {
                if heard.answer().await == StopHeard::Saved {
                    calls.call(CoreCall::StopSaved(session));
                }
            }
            let armed = matches!(
                asked.answer().await,
                Ok((CoreLinkResponse::CoreResultResponse(_), _))
            );
            calls.answered(generation, armed);
        });
    }

    /// Tells the core of the owner's stop. It asks only a process that is known to save stops and
    /// runs now, so the request is sent at once or not at all; the next process hears of a stop
    /// that was not before it starts any turn.
    pub(crate) async fn tell_stop(&self, session_id: &str) -> StopHeard {
        if !self.knows_current() {
            return StopHeard::Nothing;
        }
        match self.advertiser_of(SESSION_STOPPED) {
            Some(generation) => self.ask_to_save_stop(session_id, generation).await,
            None => StopHeard::Saved,
        }
    }

    async fn ask_to_save_stop(&self, session_id: &str, generation: u64) -> StopHeard {
        if !self.advertised_by(generation, SESSION_STOPPED) {
            return StopHeard::Saved;
        }
        let request = json!({"kind": SESSION_STOPPED, "sessionId": session_id});
        let route = Route::Only(generation);
        match self.ask_along(request, DECODE_DEADLINE, route, false).await {
            Ok((CoreLinkResponse::CoreResultResponse(_), _)) => StopHeard::Saved,
            Ok(_) => StopHeard::Held,
            Err(_) => StopHeard::Nothing,
        }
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
