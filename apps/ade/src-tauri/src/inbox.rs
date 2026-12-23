//! What the session host sent and the interface has not confirmed yet.
//!
//! The interface takes messages itself; the shell only signals that some wait. A Tauri channel
//! runs each message as a script of its own, and WebKit keeps the text of the scripts it ran, so
//! the window's memory grew with every message (pli_2e6bc861). The signal is the same script each
//! time, and a taken message is data. The signal also wakes a covered window, whose own waiting
//! request WebKit would suspend.
//!
//! An answer can be lost on its way, and Tauri then asks the same take again without telling the
//! interface. So a take only reads: the next one says how many messages arrived, and only those
//! are let go.

use std::collections::VecDeque;
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde_json::Value;

/// The messages of the live connection, in the order they came.
#[derive(Default)]
pub struct Inbox {
    held: Mutex<Held>,
}

#[derive(Default)]
struct Held {
    connection: u64,
    /// How many messages of the connection the interface confirmed; `messages` starts after them.
    confirmed: usize,
    messages: VecDeque<Value>,
    /// Whether a signal went out that no take followed yet.
    signalled: bool,
}

impl Inbox {
    /// Starts connection `connection`; what an earlier one left is dropped with it.
    pub fn open(&self, connection: u64) {
        *self.held() = Held {
            connection,
            ..Held::default()
        };
    }

    /// Keeps `message` and says whether to signal: only the first message after a take does,
    /// since the take it leads to brings every later one. A replaced connection's are dropped.
    pub fn put(&self, connection: u64, message: Value) -> bool {
        let mut held = self.held();
        if held.connection != connection {
            return false;
        }
        held.messages.push_back(message);
        !std::mem::replace(&mut held.signalled, true)
    }

    /// Every message of connection `connection` after the first `received`, which the interface
    /// has and which are let go; nothing for a replaced connection. The same take asked again
    /// answers the same messages, and those that came since.
    pub fn take(&self, connection: u64, received: usize) -> Vec<Value> {
        let mut held = self.held();
        if held.connection != connection {
            return Vec::new();
        }
        let arrived = received
            .saturating_sub(held.confirmed)
            .min(held.messages.len());
        held.messages.drain(..arrived);
        held.confirmed += arrived;
        held.signalled = false;
        held.messages.iter().cloned().collect()
    }

    fn held(&self) -> MutexGuard<'_, Held> {
        // Nothing between two changes of one call can panic, so a poisoned lock holds whole state.
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::Inbox;

    #[test]
    fn signals_once_for_the_messages_one_take_brings_in_order() {
        let inbox = Inbox::default();
        inbox.open(1);
        assert!(inbox.put(1, json!("a")));
        assert!(!inbox.put(1, json!("b")));
        assert_eq!(inbox.take(1, 0), [json!("a"), json!("b")]);
        assert!(
            inbox.put(1, json!("c")),
            "a message after a take signals again, even while the taken ones are unconfirmed"
        );
        assert_eq!(inbox.take(1, 2), [json!("c")]);
        assert!(inbox.take(1, 3).is_empty());
    }

    #[test]
    fn a_take_asked_again_loses_nothing() {
        let inbox = Inbox::default();
        inbox.open(1);
        inbox.put(1, json!("a"));
        inbox.put(1, json!("b"));
        assert_eq!(inbox.take(1, 0), [json!("a"), json!("b")]);
        inbox.put(1, json!("c"));
        assert_eq!(inbox.take(1, 0), [json!("a"), json!("b"), json!("c")]);
        assert_eq!(inbox.take(1, 1), [json!("b"), json!("c")]);
        assert_eq!(
            inbox.take(1, 0),
            [json!("b"), json!("c")],
            "a confirmed message is let go"
        );
    }

    #[test]
    fn a_confirming_take_asked_again_lets_go_nothing_more() {
        let inbox = Inbox::default();
        inbox.open(1);
        inbox.put(1, json!("a"));
        inbox.put(1, json!("b"));
        inbox.put(1, json!("c"));
        assert_eq!(inbox.take(1, 1), [json!("b"), json!("c")]);
        assert_eq!(inbox.take(1, 1), [json!("b"), json!("c")]);
    }

    #[test]
    fn a_replaced_connection_neither_adds_nor_takes() {
        let inbox = Inbox::default();
        inbox.open(1);
        assert!(inbox.put(1, json!("old")));
        inbox.take(1, 1);
        inbox.open(2);
        assert!(!inbox.put(1, json!("late")));
        assert!(inbox.put(2, json!("new")));
        assert!(inbox.take(1, 0).is_empty());
        assert_eq!(inbox.take(2, 0), [json!("new")]);
    }
}
