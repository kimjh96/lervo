//! What the adapter does so a core can start turns on its own (core link, "Turns the core
//! starts"): it asks each resident process for them, and reports what became of each.

use lervo_session_core::ports::{CoreCall, StopHeard, TurnOutcome, TurnReport};
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::json;
use tokio::sync::oneshot;

use crate::decoder::TurnEnd;
use crate::link::{LinkError, Route};
use crate::names::{
    CORE_NOTICES, DECODER_MESSAGE_ID, SESSION_STOPPED, TURNS_ENDED, TURNS_UNREAD, TURNS_UNWATCH,
    TURNS_WATCH,
};
use crate::queued::{Queued, queue};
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
/// The messages told of likewise; the rest follow once it sends turns.
const NAMED_MESSAGES: usize = 64;

impl CoreLink {
    /// Asks the resident process of `generation` to send its turns, when it advertised that it
    /// can: once per process and without holding up the answer that advertised it.
    pub(crate) fn watch_turns(&self, generation: u64) {
        if !self.advertised_by(generation, TURNS_WATCH) {
            return;
        }
        let Some(asked) = self.link.calls().ask(generation) else {
            return;
        };
        let core = self.clone();
        tokio::spawn(async move {
            // Nothing is sent to a provider from here until the lists are queued.
            let calls = core.link.calls();
            let lists = calls.sending.write().await;
            // The process asked before sends no more: its turns are dropped from now on, so it
            // stops looking and gives none, not even with what a session it holds writes.
            let unwatched = match asked.before {
                Some(before) => core.unwatch(before).await,
                None => None,
            };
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
            // Likewise what it may not have heard of the owner's messages, so it never says that
            // nobody knows of one whose words went back.
            let mut messages = Vec::new();
            if core.advertised_by(generation, DECODER_MESSAGE_ID) {
                for report in now.messages.into_iter().take(NAMED_MESSAGES) {
                    let (core, id) = (core.clone(), report.id.clone());
                    let asked = async move { core.send_report_on(&report, generation).await };
                    messages.push((id, queue(asked).await));
                }
            }
            let (running, unknown) = (named(now.turns), named(now.unknown));
            let mut request = json!({"kind": TURNS_WATCH, "running": running, "unknown": unknown});
            if core.advertised_by(generation, DECODER_MESSAGE_ID) {
                request["messageIds"] = json!(true);
            }
            // Never `nextSteps`: the conversation shows no line of a turn's next steps
            // (pli_4d6789bf), so the core keeps holding that line back.
            if core.advertised_by(generation, CORE_NOTICES) {
                request["notices"] = json!(true);
            }
            let asking = core.clone();
            let asked = queue(async move {
                asking
                    .ask_on(request, COMMAND_DEADLINE, Some(generation), false)
                    .await
            })
            .await;
            drop(lists);
            if let Some(unwatched) = unwatched {
                // One that does not answer looks on, as one that did not advertise the request
                // does; what it sends is not heard either way.
                let _ = unwatched.answer().await;
            }
            for (session, heard) in stops {
                if heard.answer().await == StopHeard::Saved {
                    calls.call(CoreCall::StopSaved(session));
                }
            }
            for (id, heard) in messages {
                if heard.answer().await {
                    calls.call(CoreCall::Reported(id));
                }
            }
            let armed = matches!(
                asked.answer().await,
                Ok((CoreLinkResponse::CoreResultResponse(_), _))
            );
            calls.answered(generation, armed);
        });
    }

    /// Tells the process of `generation`, current or draining, that another one is asked for the
    /// turns, when it advertised that it hears so; queued, and not awaited.
    async fn unwatch(
        &self,
        generation: u64,
    ) -> Option<Queued<Result<(CoreLinkResponse, u64), LinkError>>> {
        if !self.advertised_by(generation, TURNS_UNWATCH) {
            return None;
        }
        let (asking, request) = (self.clone(), json!({"kind": TURNS_UNWATCH}));
        let route = Route::Holder(generation);
        Some(
            queue(async move {
                asking
                    .ask_along(request, DECODE_DEADLINE, route, false)
                    .await
            })
            .await,
        )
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

    /// Tells the process that sends turns, or is asked to, that the session's turn no longer runs,
    /// unless that process decoded its end itself. A turn stays on the process it started on
    /// across a CLI upgrade, so the process that replaced it, which `turns.watch` told that the
    /// turn runs, would otherwise wait for the session's process to end before it starts anything
    /// for that agent (pli_18bc49f9). An end that no process read is told to whichever sends turns,
    /// also when the turn ran on it (pli_c1577541). The session counts the turn as ended before
    /// this, and the request is queued under the lock the lists are made under: a `turns.watch`
    /// made later does not name the turn, and one made earlier reaches the process first. The
    /// receiver ends once the request is queued, or once it is known that nobody is told.
    pub(crate) fn tell_turn_ended(&self, session_id: &str, end: TurnEnd) -> oneshot::Receiver<()> {
        let (core, session_id) = (self.clone(), session_id.to_owned());
        let (telling, told) = oneshot::channel();
        tokio::spawn(async move {
            // Dropped where the task returns early too.
            let telling = telling;
            let calls = core.link.calls();
            let lists = calls.sending.read().await;
            let unheard = |watching: &u64| match end {
                TurnEnd::DecodedOn(generation) => *watching != generation,
                TurnEnd::Unread => true,
            };
            let Some(generation) = calls.watching().filter(unheard) else {
                return;
            };
            if !core.advertised_by(generation, TURNS_ENDED) {
                return;
            }
            let mut request = json!({"kind": TURNS_ENDED, "sessionId": session_id});
            if matches!(end, TurnEnd::Unread) && core.advertised_by(generation, TURNS_UNREAD) {
                request["unread"] = json!(true);
            }
            let route = Route::Only(generation);
            let asking = core.clone();
            let asked = queue(async move {
                asking
                    .ask_along(request, DECODE_DEADLINE, route, false)
                    .await
            })
            .await;
            drop(lists);
            drop(telling);
            // A process that does not answer counts the turn until the session's process ends, as
            // one that did not advertise the request does; the next process's lists leave it out.
            let _ = asked.answer().await;
        });
        told
    }

    /// Sends a report only to the process that sends turns. False when none does or it did not
    /// answer. A process that knows no such turn has taken the report too: nothing is left to
    /// say to it.
    pub(crate) async fn send_turn_report(&self, report: &TurnReport) -> bool {
        match self.link.calls().armed() {
            Some(generation) => self.send_report_on(report, generation).await,
            None => false,
        }
    }

    async fn send_report_on(&self, report: &TurnReport, generation: u64) -> bool {
        let (outcome, code) = match &report.outcome {
            TurnOutcome::Written => ("written", None),
            TurnOutcome::Returned(code) => ("returned", Some(code)),
            TurnOutcome::Unknown(code) => ("unknown", Some(code)),
        };
        let mut request =
            json!({"kind": "turns.report", "deliveryId": report.id, "outcome": outcome});
        for (field, value) in [("sessionId", report.session.as_ref()), ("code", code)] {
            if let Some(value) = value {
                request[field] = json!(value);
            }
        }
        let route = Route::Only(generation);
        self.ask_along(request, DECODE_DEADLINE, route, false)
            .await
            .is_ok()
    }
}
