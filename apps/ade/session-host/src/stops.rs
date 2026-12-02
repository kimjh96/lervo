//! The owner's Stop (core link, "Turns the core starts"). It reaches the provider at once, whatever
//! the core does: the core is told first and its answer is not waited for.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use lervo_session_core::ports::{Core, StopHeard};
use lervo_session_protocol::Identifier;
use tokio::time::Instant;

use crate::host::Host;
use crate::messages;
use crate::native::Brake;
use crate::session::{Command, Reply, SessionHandle};

/// How long a provider has to stop its turn before it is ended.
const TIME_TO_STOP: Duration = Duration::from_secs(2);
/// The notice of a provider that runs on although it was ended.
const STOP_FAILED: &str = "stop_failed";
/// The notice of a stop the core did not answer for. It holds, and the next core saves it.
const STOP_UNSAVED: &str = "stop_unsaved";
/// The notice of a stop that nothing saved, so it may not outlast a restart.
const STOP_UNKEPT: &str = "stop_unkept";

impl<C: Core> Host<C> {
    /// Ends the provider two seconds after the owner pressed Stop, when the turn that ran then
    /// still runs. A turn that started since is not touched.
    fn end_unless_stopped(
        &self,
        session: &Identifier,
        handle: &SessionHandle,
        brake: Brake,
        turn: u64,
        pressed: Instant,
    ) {
        let (turns, handle, session) = (
            Arc::clone(&self.room.turns),
            handle.clone(),
            session.as_str().to_owned(),
        );
        tokio::spawn(async move {
            tokio::time::sleep_until(pressed + TIME_TO_STOP).await;
            if turns.turn(&session) != Some(turn) || !handle.is_running() || brake.force().await {
                return;
            }
            handle
                .send(Command::Notice {
                    code: STOP_FAILED.to_owned(),
                    parameters: BTreeMap::new(),
                })
                .await;
        });
    }

    /// The owner wrote in the session, so its agent may go on. It counts from when the words
    /// arrive: a stop after them holds, also while they wait for the core.
    pub(crate) fn go_on_for_owner(&self, session: &Identifier) {
        if self.room.turns.go_on(session.as_str()) {
            let turns = Arc::clone(&self.room.turns);
            tokio::spawn(async move { turns.save().await });
        }
    }

    /// Stops the session's turn and holds its agent until the owner writes there. The provider has
    /// two seconds from here, whatever else waits; one that still runs that turn is ended with what
    /// it started. False when the provider can be asked only through the core, by the session
    /// itself.
    pub(crate) async fn stop_for_owner(
        &self,
        session: &Identifier,
        handle: &SessionHandle,
        request: &Identifier,
        reply: &Reply,
    ) -> bool {
        let pressed = Instant::now();
        // From here nothing starts for the agent, also while the rest of this takes long.
        self.room.turns.stop(session.as_str());
        let turn = self.room.turns.turn(session.as_str());
        if let (Some(turn), Some(brake)) = (turn, handle.brake()) {
            self.end_unless_stopped(session, handle, brake, turn, pressed);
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
        let brake = handle.brake().filter(Brake::armed);
        let pulled = brake.is_some();
        // Without a turn there is nothing to stop, and a message on its way is not written.
        if let Some(brake) = brake
            && turn.is_some()
        {
            brake.pull().await;
        }
        if pulled {
            reply.send(messages::interrupted(request, session));
        }
        let (turns, handle, stopped) = (
            Arc::clone(&self.room.turns),
            handle.clone(),
            session.as_str().to_owned(),
        );
        tokio::spawn(async move {
            let kept = turns.save().await;
            if pulled {
                handle.send(Command::OwnerStopped).await;
            }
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
            };
            handle.send(notice).await;
        });
        pulled
    }
}
