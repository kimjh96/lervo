//! When the carried indexes are brought within their limit (ADR-0917): once after the session
//! host starts and after each carry, behind every start, one segment at a time with a rest
//! between, so the work the owner sees comes first.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use lervo_session_core::ports::Core;
use lervo_session_core::retention::CARRIED_LIMIT_BYTES;
use lervo_session_store::StoreError;
use tokio::sync::Notify;

use crate::carried::{Outcome, Pass};
use crate::diagnostics::{Diagnostics, Field};
use crate::host::Host;

/// The rest after each segment. A segment takes a few milliseconds.
const REST: Duration = Duration::from_millis(50);

/// What carries and the pass that bounds their indexes share.
#[derive(Default)]
pub(crate) struct CarriedIndexes {
    changing: Mutex<()>,
    carried: Notify,
}

impl CarriedIndexes {
    /// Waits for whoever changes a carried index now. Held only on blocking threads: for one step
    /// of a pass, or for a whole carry, which moves the directories a step works in.
    pub(crate) fn hold(&self) -> MutexGuard<'_, ()> {
        // The lock guards files, and every change to them leaves them whole, so a panic did too.
        self.changing.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Asks for a pass over what a carry left. Asked during one, another follows it.
    pub(crate) fn changed(&self) {
        self.carried.notify_one();
    }
}

/// Runs a pass now and after each carry, until the host ends.
pub(crate) async fn follow<C: Core>(host: Weak<Host<C>>) {
    loop {
        let Some(running) = host.upgrade() else {
            return;
        };
        let indexes = Arc::clone(&running.carried);
        let pass = Pass::new(running.indexes.clone(), CARRIED_LIMIT_BYTES);
        let diagnostics = running.diagnostics.clone();
        // Not held through the pass, so the host ends when it stops serving.
        drop(running);
        match run(pass, &indexes).await {
            Some(outcome) => record(&outcome, &diagnostics),
            None => diagnostics.record(
                "session.carried_limit_failed",
                &[("reason", Field::Code("task_failed"))],
            ),
        }
        indexes.carried.notified().await;
    }
}

/// Every step of `pass`, or `None` when a step panicked.
async fn run(mut pass: Pass, indexes: &Arc<CarriedIndexes>) -> Option<Outcome> {
    loop {
        let held = Arc::clone(indexes);
        let more;
        (pass, more) = tokio::task::spawn_blocking(move || {
            let _held = held.hold();
            let more = pass.step();
            (pass, more)
        })
        .await
        .ok()?;
        if !more {
            return Some(pass.outcome());
        }
        tokio::time::sleep(REST).await;
    }
}

fn record(outcome: &Outcome, diagnostics: &Diagnostics) {
    if outcome.packed + outcome.shortened > 0 {
        let fields = [
            ("packed", Field::Number(outcome.packed)),
            ("shortened", Field::Number(outcome.shortened)),
            ("freed_bytes", Field::Number(outcome.freed)),
        ];
        diagnostics.record("session.carried_reduced", &fields);
    }
    if let Some(bytes) = outcome.over {
        let fields = [
            ("bytes", Field::Number(bytes)),
            ("limit_bytes", Field::Number(CARRIED_LIMIT_BYTES)),
        ];
        diagnostics.record("session.carried_over_limit", &fields);
    }
    for (index, error) in &outcome.failed {
        let reason = match error {
            StoreError::Io(error) => format!("{:?}", error.kind()),
            // An index error's text starts with its code.
            error => error
                .to_string()
                .split(':')
                .next()
                .unwrap_or_default()
                .to_owned(),
        };
        let fields = [
            ("session", Field::Code(index)),
            ("reason", Field::Code(&reason)),
        ];
        diagnostics.record("session.carried_limit_failed", &fields);
    }
}

#[cfg(test)]
mod tests;
