//! The turns the resident processes send on their own (core-link protocol, "Turns the core
//! starts"): the session host's listener, and which process's word it takes.

use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use lervo_session_core::ports::{CallSink, CoreCall, RoomDelivery};

use crate::changes::Changes;

/// Where the messages that answer no request go. Every resident process shares both.
#[derive(Clone, Default)]
pub(crate) struct Unasked {
    pub(crate) changes: Arc<Changes>,
    pub(crate) calls: Arc<Calls>,
}

/// The listener for calls, and the resident process that sends them. Every resident process
/// shares it, so one that drains after a CLI upgrade is not heard beside the one that replaced it.
#[derive(Default)]
pub(crate) struct Calls {
    /// Set once, by the session host.
    sink: OnceLock<CallSink>,
    watched: Mutex<Watched>,
}

/// The process asked to send its turns, by its generation, and whether it agreed.
#[derive(Default)]
struct Watched {
    asked: Option<u64>,
    armed: bool,
}

impl Calls {
    /// Sends calls to `sink` from now on. Only the first sink is kept.
    pub(crate) fn listen(&self, sink: CallSink) {
        let _ = self.sink.set(sink);
    }

    /// Whether to ask the process of `generation` to send its turns: once per process, and only
    /// when something listens.
    pub(crate) fn ask(&self, generation: u64) -> bool {
        let mut watched = self.watched();
        if self.sink.get().is_none() || watched.asked == Some(generation) {
            return false;
        }
        *watched = Watched {
            asked: Some(generation),
            armed: false,
        };
        true
    }

    /// Records whether the process of `generation` sends its turns. A refusal lets its next
    /// advertisement ask again.
    pub(crate) fn answered(&self, generation: u64, armed: bool) {
        let mut watched = self.watched();
        if watched.asked == Some(generation) {
            watched.armed = armed;
            if !armed {
                watched.asked = None;
            }
        }
    }

    /// Passes on the turns the process of `generation` sent, when it is the one asked last. The
    /// process that replaced another sends every turn that was never reported as written.
    pub(crate) fn heard(&self, generation: u64, deliveries: Vec<RoomDelivery>) {
        if self.watched().asked == Some(generation) {
            for delivery in deliveries {
                self.call(CoreCall::Deliver(delivery));
            }
        }
    }

    /// The process of `generation` ended. When it was the one that sends turns, nothing else
    /// would start the next one while no session writes.
    pub(crate) fn ended(&self, generation: u64) {
        let lost = {
            let mut watched = self.watched();
            let lost = watched.asked == Some(generation) && watched.armed;
            if watched.asked == Some(generation) {
                *watched = Watched::default();
            }
            lost
        };
        if lost {
            self.call(CoreCall::Lost);
        }
    }

    /// Says that a process answered for the first time.
    pub(crate) fn reached(&self) {
        self.call(CoreCall::Reached);
    }

    fn call(&self, call: CoreCall) {
        if let Some(sink) = self.sink.get() {
            sink(call);
        }
    }

    fn watched(&self) -> MutexGuard<'_, Watched> {
        self.watched.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    // A failing setup step should stop the test at once, so this test module may unwrap.
    #![allow(clippy::unwrap_used)]

    use std::sync::{Arc, Mutex};

    use lervo_session_core::ports::{CoreCall, RoomDelivery};

    use super::Calls;

    fn turn(id: &str) -> RoomDelivery {
        RoomDelivery {
            delivery_id: id.to_owned(),
            workspace_id: "wsp_1".to_owned(),
            agent_id: "agt_arin".to_owned(),
            session_id: None,
            source_session_id: None,
            text: "Review the fix.".to_owned(),
        }
    }

    #[test]
    fn asks_each_process_once_and_hears_only_the_one_asked_last() {
        let calls = Calls::default();
        assert!(!calls.ask(1), "nothing listens yet");
        let seen: Arc<Mutex<Vec<CoreCall>>> = Arc::default();
        let sink = Arc::clone(&seen);
        calls.listen(Box::new(move |call| sink.lock().unwrap().push(call)));
        assert!(calls.ask(1));
        assert!(!calls.ask(1), "once per process");
        calls.answered(1, false);
        assert!(calls.ask(1), "a refusal is asked again");
        calls.answered(1, true);
        calls.heard(1, vec![turn("call_1")]);
        // A newer process took over; the old one drains and ends.
        assert!(calls.ask(2));
        calls.answered(1, true);
        calls.heard(1, vec![turn("call_2")]);
        calls.ended(1);
        calls.ended(2);
        assert_eq!(
            *seen.lock().unwrap(),
            [CoreCall::Deliver(turn("call_1"))],
            "a process that never agreed loses nothing"
        );
        assert!(calls.ask(3));
        calls.answered(3, true);
        calls.ended(3);
        assert_eq!(seen.lock().unwrap().last(), Some(&CoreCall::Lost));
    }
}
