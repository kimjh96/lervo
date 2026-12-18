//! The turns the resident processes send on their own (core-link protocol, "Turns the core
//! starts"): the session host's listener, and which process's word it takes.

use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use lervo_session_core::ports::{
    CallSink, ConversationNotice, CoreCall, RoomDelivery, Running, RunningTurns,
};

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
    /// What tells which turns run, set with the sink.
    running: OnceLock<RunningTurns>,
    watched: Mutex<Watched>,
    /// Held to read while a message for a provider is queued for the core, and to write while the
    /// lists of running turns are made and queued, never while an answer is awaited. The core handles what arrives in order, so a
    /// turn it heard of before the lists and that they leave out would look cut off.
    pub(crate) sending: tokio::sync::RwLock<()>,
}

/// The process asked to send its turns, by its generation, and whether it agreed.
#[derive(Default)]
struct Watched {
    asked: Option<u64>,
    armed: bool,
    /// Whether any process ever agreed.
    ever: bool,
    /// The process asked last, also after it refused or ended: one asked in vain may still send.
    last: Option<u64>,
}

/// A process was asked for its turns. The process asked before it, if another, sends none from
/// now on: the session host drops its turns, so it is told to stop looking (pli_3c8d04bb).
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Asked {
    pub(crate) before: Option<u64>,
}

impl Calls {
    /// Sends calls to `sink` from now on. Only the first sink is kept.
    pub(crate) fn listen(&self, sink: CallSink, running: RunningTurns) {
        let _ = self.running.set(running);
        let _ = self.sink.set(sink);
    }

    /// The sessions whose turn runs now, and those of which nobody can tell.
    pub(crate) fn running(&self) -> Running {
        let running = self.running.get();
        running.map_or_else(Running::default, |running| running())
    }

    /// The process that sends turns and takes reports, by its generation.
    pub(crate) fn armed(&self) -> Option<u64> {
        let watched = self.watched();
        watched.asked.filter(|_| watched.armed)
    }

    /// The process that sends turns, or that is asked to, by its generation. A `turns.watch` it
    /// is asked comes before anything queued for it after the lists were made.
    pub(crate) fn watching(&self) -> Option<u64> {
        self.watched().asked
    }

    /// Whether a process ever sent turns. It stays so while the next one starts, so a turn that
    /// goes back in between is not kept for an older core's sake.
    pub(crate) fn ever_armed(&self) -> bool {
        self.watched().ever
    }

    /// Whether to ask the process of `generation` to send its turns: once per process, only when
    /// something listens, and never one older than the process asked last. Generations only grow,
    /// so an older one drains; a word of it that comes late, as an answer to a base command it
    /// still took, would otherwise take the turns back and tell the newer one to stop looking
    /// (Orin, #1842).
    pub(crate) fn ask(&self, generation: u64) -> Option<Asked> {
        let mut watched = self.watched();
        let older = watched.last.is_some_and(|last| generation < last);
        if self.sink.get().is_none() || watched.asked == Some(generation) || older {
            return None;
        }
        let before = watched.last.filter(|last| *last != generation);
        watched.asked = Some(generation);
        watched.armed = false;
        watched.last = Some(generation);
        Some(Asked { before })
    }

    /// Records whether the process of `generation` sends its turns. A refusal lets its next
    /// advertisement ask again.
    pub(crate) fn answered(&self, generation: u64, armed: bool) {
        let watching = {
            let mut watched = self.watched();
            let asked = watched.asked == Some(generation);
            if asked {
                watched.armed = armed;
                watched.ever |= armed;
                watched.asked = watched.asked.filter(|_| armed);
            }
            asked && armed
        };
        if watching {
            self.call(CoreCall::Watching);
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

    /// Passes on the lines a process says, also one that drains: each is said once, so nothing else
    /// would show it.
    pub(crate) fn said(&self, notices: Vec<ConversationNotice>) {
        for notice in notices {
            self.call(CoreCall::Notice(notice));
        }
    }

    /// The process of `generation` ended. When it was the one that sends turns, nothing else
    /// would start the next one while no session writes.
    pub(crate) fn ended(&self, generation: u64) {
        let lost = {
            let mut watched = self.watched();
            let lost = watched.asked == Some(generation) && watched.armed;
            if watched.asked == Some(generation) {
                watched.asked = None;
                watched.armed = false;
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

    pub(crate) fn call(&self, call: CoreCall) {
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

    use lervo_session_core::ports::{CoreCall, RoomDelivery, Running};

    use super::{Asked, Calls};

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
        assert_eq!(calls.ask(1), None, "nothing listens yet");
        let seen: Arc<Mutex<Vec<CoreCall>>> = Arc::default();
        let sink = Arc::clone(&seen);
        calls.listen(
            Box::new(move |call| sink.lock().unwrap().push(call)),
            Box::new(Running::default),
        );
        assert_eq!(calls.ask(1), Some(Asked { before: None }));
        assert_eq!(calls.ask(1), None, "once per process");
        calls.answered(1, false);
        assert_eq!(
            calls.ask(1),
            Some(Asked { before: None }),
            "a refusal is asked again, and nothing else was asked"
        );
        calls.answered(1, true);
        calls.heard(1, vec![turn("call_1")]);
        // A newer process took over; the old one drains and ends.
        assert_eq!(
            calls.ask(2),
            Some(Asked { before: Some(1) }),
            "the process asked before sends no more"
        );
        assert_eq!(
            calls.ask(1),
            None,
            "a late word of the draining process takes nothing back from the newer one (Orin, #1842)"
        );
        assert_eq!(calls.watching(), Some(2));
        calls.answered(1, true);
        calls.heard(1, vec![turn("call_2")]);
        calls.ended(1);
        calls.ended(2);
        assert_eq!(
            calls.ask(1),
            None,
            "the process asked last ended, and an older one's late word still takes nothing (Orin, #1842)"
        );
        assert_eq!(
            *seen.lock().unwrap(),
            [CoreCall::Watching, CoreCall::Deliver(turn("call_1"))],
            "a process that never agreed loses nothing"
        );
        assert_eq!(calls.armed(), None);
        assert!(calls.ever_armed());
        assert_eq!(
            calls.ask(3),
            Some(Asked { before: Some(2) }),
            "also when the one asked before ended, which may have sent nothing"
        );
        calls.answered(3, true);
        calls.ended(3);
        assert_eq!(
            seen.lock().unwrap()[2..],
            [CoreCall::Watching, CoreCall::Lost]
        );
    }
}
