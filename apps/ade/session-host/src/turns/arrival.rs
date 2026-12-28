//! A message of the owner's between its arrival and its answer. It may wait behind another message
//! or a stop before its session gets to it, and `message.check` must not call it absent meanwhile:
//! the interface would give its words back while they still go to the agent.

use std::collections::BTreeMap;
use std::sync::Arc;

use super::{MessageOutcome, Phase, Turns, lock};

/// The numbers of the messages that arrived and have no answer yet, with how often each did: one
/// may be sent again with its number.
#[derive(Default)]
pub(super) struct Arrivals(BTreeMap<String, usize>);

impl Arrivals {
    pub(super) fn holds(&self, id: &str) -> bool {
        self.0.contains_key(id)
    }

    fn add(&mut self, id: &str) {
        *self.0.entry(id.to_owned()).or_default() += 1;
    }

    fn remove(&mut self, id: &str) {
        if let Some(count) = self.0.get_mut(id) {
            *count -= 1;
            if *count == 0 {
                self.0.remove(id);
            }
        }
    }
}

/// Counts its message as on its way for as long as it lives, whichever way the message ends.
pub(crate) struct Arrival {
    turns: Arc<Turns>,
    id: String,
}

impl Arrival {
    pub(super) fn new(turns: &Arc<Turns>, id: String) -> Self {
        lock(&turns.arrivals).add(&id);
        Self {
            turns: Arc::clone(turns),
            id,
        }
    }

    /// Keeps what the message's answer says, unless the ledger knows more: a message refused before
    /// its session got to it is in no ledger. The next save writes it.
    pub(crate) fn answered(&self, written: bool) {
        let mut ledger = lock(&self.turns.ledger);
        if ledger.message_outcome(&self.id) == MessageOutcome::Absent {
            let phase = if written {
                Phase::Written
            } else {
                Phase::Returned
            };
            ledger.end(&self.id, phase);
        }
    }
}

impl Drop for Arrival {
    fn drop(&mut self) {
        lock(&self.turns.arrivals).remove(&self.id);
        self.turns.changed.send_modify(|count| *count += 1);
    }
}

#[cfg(test)]
#[path = "../../tests/unit/turns/arrival.rs"]
mod tests;
