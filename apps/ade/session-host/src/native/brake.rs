//! Stopping a provider's turn without the session's actor and without the core. The actor waits for
//! the core's answer to each piece of output, up to half a minute while the core is slow, and a
//! stop must not (core link, "Turns the core starts").

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use lervo_session_stream::StreamInput;

/// How long a stop waits for the provider to take its bytes before it is answered.
const LONGEST_WAIT: Duration = Duration::from_secs(2);

/// The way to a running provider that a stop takes.
#[derive(Clone)]
pub(crate) struct Brake {
    input: StreamInput,
    /// The bytes that stop a turn, once the core gave them.
    bytes: Arc<Mutex<Option<Vec<u8>>>>,
}

impl Brake {
    pub(super) fn new(input: StreamInput) -> Self {
        Self {
            input,
            bytes: Arc::default(),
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

    /// Asks the provider to stop. False when the bytes are not known, so only the core can.
    pub(crate) async fn pull(&self) -> bool {
        let Some(bytes) = self.bytes().clone() else {
            return false;
        };
        let input = self.input.clone();
        // On its own task, so a provider that reads nothing holds up no other message, and the
        // bytes are never written half. One that ended has nothing to stop.
        let written = tokio::spawn(async move { input.write(&bytes).await });
        let _ = tokio::time::timeout(LONGEST_WAIT, written).await;
        true
    }

    fn bytes(&self) -> MutexGuard<'_, Option<Vec<u8>>> {
        self.bytes.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
