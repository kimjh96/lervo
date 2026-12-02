//! The deliveries a session took, so the agent gets each turn once (Lervo ADE rooms, "The core link
//! and the session host").

use std::collections::{HashMap, VecDeque};

/// Performed deliveries the worker remembers, the oldest forgotten first.
const REMEMBERED_DELIVERIES: usize = 1024;

/// The deliveries a session took, by `deliveryId`, with the session that wrote each. The core cannot always tell whether the
/// session host read a delivery, so it may offer one again; the agent still gets the turn once.
/// A delivery no session took, or one its session reports as unwritten, is not remembered. The
/// memory lasts as long as the session host runs.
#[derive(Default)]
pub(super) struct Performed {
    order: VecDeque<String>,
    known: HashMap<String, Option<String>>,
}

impl Performed {
    pub(super) fn contains(&self, delivery_id: &str) -> bool {
        self.known.contains_key(delivery_id)
    }

    /// The session that wrote the delivery's turn; none while it waits.
    pub(super) fn writer(&self, delivery_id: &str) -> Option<&str> {
        self.known.get(delivery_id)?.as_deref()
    }

    pub(super) fn wrote(&mut self, delivery_id: &str, session: &str) {
        self.remember(delivery_id);
        let writer = Some(session.to_owned());
        self.known.insert(delivery_id.to_owned(), writer);
    }

    pub(super) fn remember(&mut self, delivery_id: &str) {
        if self.contains(delivery_id) {
            return;
        }
        self.known.insert(delivery_id.to_owned(), None);
        self.order.push_back(delivery_id.to_owned());
        if self.order.len() > REMEMBERED_DELIVERIES
            && let Some(oldest) = self.order.pop_front()
        {
            self.known.remove(&oldest);
        }
    }

    pub(super) fn forget(&mut self, delivery_id: &str) {
        if self.known.remove(delivery_id).is_some() {
            self.order.retain(|known| known != delivery_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Performed, REMEMBERED_DELIVERIES};

    #[test]
    fn remembers_a_bounded_number_of_deliveries_and_forgets_the_oldest() {
        let mut performed = Performed::default();
        for number in 0..=REMEMBERED_DELIVERIES {
            performed.remember(&format!("dlv_{number}"));
            performed.remember(&format!("dlv_{number}"));
        }
        assert!(!performed.contains("dlv_0"));
        assert!(performed.contains("dlv_1"));
        assert!(performed.contains(&format!("dlv_{REMEMBERED_DELIVERIES}")));
        assert_eq!(performed.order.len(), REMEMBERED_DELIVERIES);
        assert_eq!(performed.known.len(), REMEMBERED_DELIVERIES);
    }

    #[test]
    fn knows_which_session_wrote_a_turn_and_none_for_one_that_waits() {
        let mut performed = Performed::default();
        performed.remember("call_1");
        assert_eq!(performed.writer("call_1"), None);
        performed.wrote("call_1", "ses_arin");
        performed.remember("call_1");
        assert_eq!(performed.writer("call_1"), Some("ses_arin"));
        assert_eq!(performed.order.len(), 1);
    }

    #[test]
    fn forgets_a_delivery_its_session_did_not_write() {
        let mut performed = Performed::default();
        performed.remember("dlv_written");
        performed.remember("dlv_waiting");
        performed.forget("dlv_waiting");
        performed.forget("dlv_unknown");
        assert!(performed.contains("dlv_written"));
        assert!(!performed.contains("dlv_waiting"));
        assert_eq!(performed.order, ["dlv_written"]);
    }
}
