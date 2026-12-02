//! Sending a request without waiting for its answer. The first poll queues it for the process, so
//! what is asked next arrives after it.

use std::future::Future;
use std::pin::Pin;

/// A request that is queued, and its answer.
pub(crate) enum Queued<T> {
    Answered(T),
    Waiting(Pin<Box<dyn Future<Output = T> + Send>>),
}

impl<T> Queued<T> {
    pub(crate) async fn answer(self) -> T {
        match self {
            Self::Answered(answer) => answer,
            Self::Waiting(rest) => rest.await,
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
