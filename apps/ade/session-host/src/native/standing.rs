//! How a native session stands still for the next program of the session host (session-host
//! protocol, "Taking over in place"). The session host asks every session at once; each one says
//! where it stands, and nothing it holds is given up before the next program runs, so a session
//! asked to go on does so as if it had never been asked.

use std::future::pending;
use std::sync::Arc;

use lervo_session_core::ports::StreamDecoder;
use lervo_session_stream::StreamProcess;
use tokio::sync::watch;

use super::{CarriedNative, Native};

/// What the session host asks of every session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Ask {
    /// Follow the provider.
    GoOn,
    /// Read nothing more from the provider once nothing is half done.
    Stand,
    /// Hand the provider to the next program.
    Leave,
}

/// Where a session stands.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Stood {
    /// It follows its provider, or something of it is half done and soon is not. The code says
    /// which.
    Busy(&'static str),
    /// It cannot stand still until someone acts, for this reason.
    Blocked(&'static str),
    /// It reads nothing, and everything it read is stored.
    Still,
    /// The next program can take it up from this.
    Left(Arc<CarriedNative>),
}

impl Stood {
    /// What keeps the session from standing still; none once it does.
    pub(crate) fn condition(&self) -> Option<&'static str> {
        match self {
            Self::Busy(condition) | Self::Blocked(condition) => Some(condition),
            Self::Still | Self::Left(_) => None,
        }
    }
}

/// The question the owner has not answered is an open request of the provider's.
const QUESTION_OPEN: &str = "question_open";
/// The session's index is damaged, so the next program could not go on from it.
const INDEX_DAMAGED: &str = "index_damaged";

/// Why a session is busy, beside what its decoder says of itself (`StreamDecoder::carry`).
mod busy {
    /// It has not looked at what the session host asks yet.
    pub(super) const FOLLOWING: &str = "following";
    /// Its provider ended, or is asked or made to.
    pub(super) const PROVIDER_ENDING: &str = "provider_ending";
    /// The owner stopped the turn that runs, and it has not ended.
    pub(super) const TURN_STOPPING: &str = "turn_stopping";
    /// What the owner wrote waits for a stop.
    pub(super) const WORDS_HELD: &str = "words_held";
    /// Its provider is about to start again on other settings.
    pub(super) const PROVIDER_RENEWING: &str = "provider_renewing";
    /// A message is shown whose end has not come.
    pub(super) const MESSAGE_OPEN: &str = "message_open";
}

/// A session's end of the asking.
pub(super) struct Standing {
    ask: watch::Receiver<Ask>,
    stood: watch::Sender<Stood>,
}

impl Standing {
    pub(super) fn new(ask: watch::Receiver<Ask>) -> (Self, watch::Receiver<Stood>) {
        let (stood, seen) = watch::channel(Stood::Busy(busy::FOLLOWING));
        (Self { ask, stood }, seen)
    }

    /// Waits for the next ask; for ever once the session host is gone.
    pub(super) async fn changed(&mut self) {
        if self.ask.changed().await.is_err() {
            pending::<()>().await;
        }
    }

    fn say(&self, stood: Stood) {
        self.stood.send_if_modified(|said| {
            let changes = *said != stood;
            if changes {
                *said = stood;
            }
            changes
        });
    }
}

impl<D: StreamDecoder> Native<D> {
    /// Does what the session host asks and says where the session stands. Returns whether the
    /// session reads nothing for now. `leaves` is false once the provider was asked to end;
    /// `unasked` says that no command waits.
    pub(super) async fn stand(
        &mut self,
        process: &StreamProcess,
        leaves: bool,
        unasked: bool,
    ) -> bool {
        let ask = *self.standing.ask.borrow_and_update();
        if ask == Ask::GoOn {
            self.standing.say(Stood::Busy(busy::FOLLOWING));
            return false;
        }
        if let Err(stood) = self.whole(process, leaves).await {
            self.standing.say(stood);
            return false;
        }
        if ask == Ask::Stand {
            self.standing.say(Stood::Still);
            return true;
        }
        if unasked && let Some(carried) = self.carry(process).await {
            self.standing.say(Stood::Left(Arc::new(carried)));
            // The next program runs before this ends, unless it could not start.
            let _ = self.standing.ask.wait_for(|ask| *ask != Ask::Leave).await;
            let _ = process.keep().await;
        }
        self.standing.say(Stood::Busy(busy::FOLLOWING));
        false
    }

    /// Whether nothing of the session is half done: neither in the provider's stream, nor in what
    /// is shown, stored, or asked. Otherwise, where the session stands instead.
    async fn whole(&mut self, process: &StreamProcess, leaves: bool) -> Result<(), Stood> {
        if self.fanout.needs_user() {
            return Err(Stood::Blocked(QUESTION_OPEN));
        }
        let ending = !leaves || self.brake.ending() || process.id().is_none();
        let half_done = [
            (ending, busy::PROVIDER_ENDING),
            (self.stopping(), busy::TURN_STOPPING),
            (self.renewal.is_underway(), busy::PROVIDER_RENEWING),
            (!self.held.is_empty(), busy::WORDS_HELD),
            (self.transcript.open().is_some(), busy::MESSAGE_OPEN),
        ];
        if let Some((_, reason)) = half_done.into_iter().find(|(open, _)| *open) {
            return Err(Stood::Busy(reason));
        }
        self.decoder.carry().map_err(Stood::Busy)?;
        // An empty read is answered after every item given before it is stored.
        match self.index.read(0, 0).await {
            Ok(Some(_)) => Ok(()),
            Ok(None) | Err(_) => Err(Stood::Blocked(INDEX_DAMAGED)),
        }
    }
}
