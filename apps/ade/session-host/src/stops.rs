//! The owner's Stop (core link, "Turns the core starts"). It reaches the provider at once, whatever
//! the core does: the core is told first and its answer is not waited for.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use lervo_session_core::ports::{Core, StopHeard};
use lervo_session_protocol::{Identifier, RequestFailedMessageCode};
use tokio::time::Instant;

use crate::host::Host;
use crate::messages;
use crate::native::Brake;
use crate::session::{Command, Reply, SessionHandle};
use crate::turns::Turns;

/// How long a provider has to stop its turn before it is ended.
const TIME_TO_STOP: Duration = Duration::from_secs(2);
/// How long a stopped session's actor has to end before its provider is ended without it. The actor
/// may be waiting for the core to read the provider's output, which a loaded core answers late,
/// so a stop waited behind it and removing a conversation failed (pli_fb018db9). The interface
/// waits 15 seconds for the end.
pub(crate) const STOP_GRACE: Duration = Duration::from_secs(8);
/// The notice of a stop the core did not answer for. It holds, and the next core saves it.
const STOP_UNSAVED: &str = "stop_unsaved";
/// The notice of a stop that nothing saved, so it may not outlast a restart.
const STOP_UNKEPT: &str = "stop_unkept";

impl<C: Core> Host<C> {
    /// Ends the session's provider, as a host that shuts down does, when the stop its actor was
    /// sent has not ended it within `STOP_GRACE`.
    pub(crate) async fn end_unless_stopped(&self, session: &Identifier) {
        let Some(handle) = self.registry().sessions.get(session).cloned() else {
            return;
        };
        if handle.ended_within(STOP_GRACE).await {
            return;
        }
        if let Some(brake) = handle.brake() {
            brake.force().await;
        }
    }

    /// The owner wrote in the session, so its agent may go on. It counts from when the words
    /// arrive: a stop after them holds, also while they wait for the core and once words after
    /// them lifted it. Answers what the words keep for `Turns::stopped_since`.
    pub(crate) fn go_on_for_owner(&self, session: &Identifier) -> u64 {
        let wrote = self.room.turns.go_on(session.as_str());
        if wrote.lifted {
            let turns = Arc::clone(&self.room.turns);
            tokio::spawn(async move { turns.save().await });
        }
        wrote.arrived
    }

    /// Stops the session's turn and holds its agent until the owner writes there. The provider has
    /// two seconds from here, whatever else waits; one that still runs that turn is ended with what
    /// it started. `reply` is answered once the turn is seen to have ended, and fails when it runs
    /// on. A turn that started since is not touched.
    pub(crate) async fn stop_for_owner(
        &self,
        session: &Identifier,
        handle: &SessionHandle,
        request: &Identifier,
        reply: Reply,
    ) {
        let deadline = Instant::now() + TIME_TO_STOP;
        // From here nothing starts for the agent, also while the rest of this takes long.
        self.room.turns.stop(session.as_str());
        let turn = self.room.turns.turn(session.as_str());
        let brake = handle.brake();
        // A turn the core is still asked for has nothing in the provider: the asking ends, and the
        // provider is never ended for it. One still being written may be in part, so it is stopped
        // as one the provider has.
        let given = turn.is_some_and(|turn| self.room.turns.given(session.as_str(), turn));
        let reached = turn.is_some_and(|turn| self.room.turns.in_provider(session.as_str(), turn));
        if turn.is_some()
            && !reached
            && let Some(brake) = &brake
        {
            brake.abandon();
        }
        match turn {
            Some(turn) => {
                if let Some(brake) = &brake {
                    brake.set_stopping(Some(turn));
                }
                let stopping = Stopping {
                    turns: Arc::clone(&self.room.turns),
                    session: session.clone(),
                    handle: handle.clone(),
                    turn,
                    deadline,
                };
                let request = request.clone();
                tokio::spawn(async move {
                    if stopping.stopped().await {
                        reply.send(messages::interrupted(&request, &stopping.session));
                        return;
                    }
                    // It runs on, so what the owner wrote meanwhile waits no longer.
                    if let Some(brake) = stopping.handle.brake() {
                        brake.set_stopping(None);
                    }
                    let timeout = RequestFailedMessageCode::SessionStopTimeout;
                    reply.send(messages::failed(&request, timeout));
                    let awake = Command::OwnerStopped { ask: false };
                    stopping.handle.send(awake).await;
                });
            }
            // There is nothing to stop, and a message on its way is not written.
            None => reply.send(messages::interrupted(request, session)),
        }
        let (core, told) = (Arc::clone(&self.core), session.as_str().to_owned());
        let mut telling = Box::pin(async move { core.owner_stopped(&told).await });
        // The first poll sends it, so the core hears of the stop before the provider does and
        // before the owner's next words. Its answer may take as long as it takes.
        let heard = tokio::select! {
            biased;
            heard = &mut telling => Some(heard),
            () = std::future::ready(()) => None,
        };
        let brake = brake.filter(Brake::armed);
        // Without the bytes the session asks the core for them. A turn still being written is
        // asked once it is, as the bytes wait behind it.
        let ask = reached && brake.is_none();
        if given && let Some(brake) = brake {
            brake.pull().await;
        }
        let (turns, handle, stopped) = (
            Arc::clone(&self.room.turns),
            handle.clone(),
            session.as_str().to_owned(),
        );
        tokio::spawn(async move {
            let (kept, _) = tokio::join!(turns.save(), handle.send(Command::OwnerStopped { ask }));
            let heard = match heard {
                Some(heard) => heard,
                None => telling.await,
            };
            let code = match (heard, kept) {
                (StopHeard::Saved, _) => {
                    turns.stop_saved(&stopped).await;
                    return;
                }
                // The core says so itself.
                (StopHeard::Held, true) => return,
                (_, true) => STOP_UNSAVED,
                (_, false) => STOP_UNKEPT,
            };
            let notice = Command::Notice {
                code: code.to_owned(),
                parameters: BTreeMap::new(),
                created_at_ms: None,
            };
            handle.send(notice).await;
        });
    }
}

/// A turn that was asked to stop.
struct Stopping {
    turns: Arc<Turns>,
    session: Identifier,
    handle: SessionHandle,
    turn: u64,
    deadline: Instant,
}

impl Stopping {
    /// Whether the turn ended, by itself or with its provider.
    async fn stopped(&self) -> bool {
        tokio::select! {
            biased;
            () = self.turns.ended(self.session.as_str(), self.turn) => return true,
            () = self.handle.ended() => return true,
            () = tokio::time::sleep_until(self.deadline) => {}
        }
        // The provider never had any of it, so there is nothing to end.
        if !self.turns.in_provider(self.session.as_str(), self.turn) {
            return true;
        }
        let forced = match self.handle.brake() {
            Some(brake) => brake.force().await,
            None => false,
        };
        // It may have ended meanwhile.
        let turn = self.turns.turn(self.session.as_str());
        forced || turn != Some(self.turn) || !self.handle.is_running()
    }
}

#[cfg(test)]
mod tests {
    // A failing setup step should stop the test at once, so this test module may unwrap.
    #![allow(clippy::unwrap_used)]

    use std::sync::Arc;

    use lervo_session_core::ports::ConversationMode;
    use tokio::time::{Duration, Instant};

    use super::Stopping;
    use crate::messages;
    use crate::session::SessionHandle;
    use crate::turns::Turns;

    #[tokio::test]
    async fn says_that_a_turn_stopped_only_once_it_did() {
        let directory = tempfile::tempdir().unwrap();
        let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
        turns.runs("ses_a", true);
        let (handle, _commands, _ended) = SessionHandle::new(ConversationMode::Native, 1);
        let stopping = |wait: u64| Stopping {
            turns: Arc::clone(&turns),
            session: messages::identifier("ses_a").unwrap(),
            handle: handle.clone(),
            turn: turns.turn("ses_a").unwrap(),
            deadline: Instant::now() + Duration::from_millis(wait),
        };
        // Nothing reaches the provider, and its turn runs on.
        assert!(!stopping(100).stopped().await);
        // A turn the core is still asked for is nothing the provider runs.
        turns.runs("ses_a", false);
        turns.runs_ahead("ses_a");
        assert!(stopping(100).stopped().await);
        // A provider that does not read what it is being written runs on.
        turns.writes("ses_a");
        assert!(!stopping(100).stopped().await);
        turns.runs("ses_a", false);
        turns.runs("ses_a", true);
        let waiting = stopping(10_000);
        let answer = tokio::spawn(async move { waiting.stopped().await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(!answer.is_finished());
        turns.runs("ses_a", false);
        assert!(answer.await.unwrap());
    }
}
