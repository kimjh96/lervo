//! Sending a request without waiting for its answer. The first poll queues it for the process, so
//! what is asked next arrives after it.

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

/// A request still waiting for its answer.
pub(crate) type Waiting<T> = Pin<Box<dyn Future<Output = T> + Send>>;

/// A request that is queued, and its answer.
pub(crate) enum Queued<T> {
    Answered(T),
    Waiting(Waiting<T>),
}

impl<T> Queued<T> {
    pub(crate) async fn answer(self) -> T {
        match self {
            Self::Answered(answer) => answer,
            Self::Waiting(rest) => rest.await,
        }
    }

    /// The answer within `wait`, or the request that still waits for it; with no `wait`, the
    /// answer whenever it comes.
    pub(crate) async fn within(self, wait: Option<Duration>) -> Result<T, Waiting<T>> {
        match (self, wait) {
            (Self::Answered(answer), _) => Ok(answer),
            (Self::Waiting(rest), None) => Ok(rest.await),
            (Self::Waiting(mut rest), Some(wait)) => tokio::time::timeout(wait, &mut rest)
                .await
                .map_err(|_| rest),
        }
    }
}

/// Queues `request`, and does not wait for its answer.
pub(crate) async fn queue<T>(request: impl Future<Output = T> + Send + 'static) -> Queued<T> {
    let mut request: Pin<Box<dyn Future<Output = T> + Send>> = Box::pin(request);
    tokio::select! {
        biased;
        answer = &mut request => Queued::Answered(answer),
        () = std::future::ready(()) => Queued::Waiting(request),
    }
}
