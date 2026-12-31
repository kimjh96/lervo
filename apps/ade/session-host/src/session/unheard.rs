//! A session between its start and its actor's first step.

use std::pin::Pin;

use super::SessionHandle;

/// A session whose actor has yet to run: it reads nothing its provider wrote, reports no status,
/// and asks and tells the core nothing. The session host registers it before it goes on, so whoever
/// hears of the session finds it.
pub(crate) struct Unheard {
    pub(crate) handle: SessionHandle,
    actor: Pin<Box<dyn Future<Output = ()> + Send>>,
}

impl Unheard {
    pub(crate) fn new(
        handle: SessionHandle,
        actor: impl Future<Output = ()> + Send + 'static,
    ) -> Self {
        Self {
            handle,
            actor: Box::pin(actor),
        }
    }

    /// Lets the session's actor run.
    pub(crate) fn go_on(self) {
        tokio::spawn(self.actor);
    }
}
