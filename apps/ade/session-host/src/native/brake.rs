//! Stopping a provider's turn without the session's actor and without the core. The actor waits for
//! the core's answer to each piece of output, up to half a minute while the core is slow, and a
//! stop must not (core link, "Turns the core starts").

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use lervo_session_stream::family::{self, Ended};
use lervo_session_stream::{StreamInput, StreamProcess};
use tokio::sync::watch;

/// How long a stop waits for the provider to take its bytes before it goes on.
const LONGEST_WAIT: Duration = Duration::from_millis(500);

/// The way to a running provider that a stop takes.
#[derive(Clone)]
pub(crate) struct Brake {
    input: StreamInput,
    process: Option<u32>,
    /// The bytes that stop a turn, once the core gave them.
    bytes: Arc<Mutex<Option<Vec<u8>>>>,
    /// The turn the owner stopped, until it is known that it runs on.
    stopping: Arc<Mutex<Option<u64>>>,
    /// How often the owner gave up a turn the core was still asked for.
    abandons: Arc<watch::Sender<u64>>,
    /// What became of a provider that was ended because it did not stop.
    ended: Arc<watch::Sender<Option<Ended>>>,
}

impl Brake {
    pub(super) fn new(process: &StreamProcess) -> Self {
        Self {
            input: process.writer(),
            process: process.id(),
            bytes: Arc::default(),
            stopping: Arc::default(),
            abandons: Arc::new(watch::Sender::new(0)),
            ended: Arc::new(watch::Sender::new(None)),
        }
    }

    /// The owner stopped this turn, or none is being stopped any more.
    pub(crate) fn set_stopping(&self, turn: Option<u64>) {
        *self.stopping.lock().unwrap_or_else(PoisonError::into_inner) = turn;
    }

    /// The turn the owner stopped last, which may have ended since.
    pub(super) fn stopping(&self) -> Option<u64> {
        *self.stopping.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The owner pressed Stop while the core was asked for what starts a turn: that asking ends,
    /// and what it was for is not written.
    pub(crate) fn abandon(&self) {
        self.abandons.send_modify(|abandons| *abandons += 1);
    }

    /// What to wait on with `abandoned` for an asking that starts now.
    pub(super) fn asked(&self) -> u64 {
        *self.abandons.borrow()
    }

    /// Resolves once the owner gave up an asking that started at `since`.
    pub(super) async fn abandoned(&self, since: u64) {
        let mut abandons = self.abandons.subscribe();
        // The sender lives as long as this brake.
        if abandons.wait_for(|now| *now != since).await.is_err() {
            std::future::pending::<()>().await;
        }
    }

    /// Keeps the bytes the decoder knows by now.
    pub(super) fn arm(&self, bytes: Option<Vec<u8>>) {
        if bytes.is_some() {
            *self.bytes() = bytes;
        }
    }

    /// Whether a stop reaches the provider without the core.
    pub(crate) fn armed(&self) -> bool {
        self.bytes().is_some()
    }

    /// Asks the provider to stop.
    pub(crate) async fn pull(&self) {
        let Some(bytes) = self.bytes().clone() else {
            return;
        };
        let input = self.input.clone();
        // On its own task, so a provider that reads nothing holds up no other message, and the
        // bytes are never written half. One that ended has nothing to stop.
        let written = tokio::spawn(async move { input.write(&bytes).await });
        let _ = tokio::time::timeout(LONGEST_WAIT, written).await;
    }

    /// Ends the provider with what it started. False when it still runs.
    pub(crate) async fn force(&self) -> bool {
        let Some(process) = self.process else {
            return false;
        };
        let Ok(ended) = tokio::task::spawn_blocking(move || family::end(process)).await else {
            return false;
        };
        if ended.provider {
            self.ended.send_replace(Some(ended));
        }
        ended.provider
    }

    /// What became of the provider, when it was ended because it did not stop.
    pub(super) fn outcome(&self) -> Option<Ended> {
        *self.ended.borrow()
    }

    /// Resolves once the provider was ended because it did not stop.
    pub(super) async fn forced(&self) -> Ended {
        let mut ended = self.ended.subscribe();
        loop {
            if let Some(ended) = *ended.borrow_and_update() {
                return ended;
            }
            // The sender lives as long as this brake.
            if ended.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        }
    }

    fn bytes(&self) -> MutexGuard<'_, Option<Vec<u8>>> {
        self.bytes.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
