//! What the session host sent and the interface has not taken yet.
//!
//! The interface takes messages itself; the shell only signals that some wait. A Tauri channel
//! runs each message as a script of its own, and WebKit keeps the text of the scripts it ran, so
//! the window's memory grew with every message (pli_2e6bc861). The signal is the same script each
//! time, and a taken message is data. The signal also wakes a covered window, whose own waiting
//! request WebKit would suspend.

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
    messages: Vec<Value>,
}

impl Inbox {
    /// Starts connection `connection`; what an earlier one left is dropped with it.
    pub fn open(&self, connection: u64) {
        *self.held() = Held {
            connection,
            messages: Vec::new(),
        };
    }

    /// Keeps `message` and says whether to signal: only the first message after a take does,
    /// since the take it leads to brings every later one. A replaced connection's are dropped.
    pub fn put(&self, connection: u64, message: Value) -> bool {
        let mut held = self.held();
        if held.connection != connection {
            return false;
        }
        held.messages.push(message);
        held.messages.len() == 1
    }

    /// Everything that waits for connection `connection`; nothing for a replaced one.
    pub fn take(&self, connection: u64) -> Vec<Value> {
        let mut held = self.held();
        if held.connection != connection {
            return Vec::new();
        }
        std::mem::take(&mut held.messages)
    }

    fn held(&self) -> MutexGuard<'_, Held> {
        // Each change is one assignment or push, so a panic elsewhere leaves nothing half done.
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
        assert!(inbox.put(1, json!(1)));
        assert!(!inbox.put(1, json!(2)));
        assert_eq!(inbox.take(1), [json!(1), json!(2)]);
        assert!(inbox.take(1).is_empty());
        assert!(
            inbox.put(1, json!(3)),
            "a message after a take signals again"
        );
    }

    #[test]
    fn a_replaced_connection_neither_adds_nor_takes() {
        let inbox = Inbox::default();
        inbox.open(1);
        assert!(inbox.put(1, json!("old")));
        inbox.open(2);
        assert!(!inbox.put(1, json!("late")));
        assert!(inbox.put(2, json!("new")));
        assert!(inbox.take(1).is_empty());
        assert_eq!(inbox.take(2), [json!("new")]);
    }
}
