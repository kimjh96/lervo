//! The deliveries a session took, so the agent gets each turn once (Lervo ADE rooms, "The core link
//! and the session host").

use std::collections::{HashMap, VecDeque};

use lervo_session_core::ports::TurnReport;

/// Performed deliveries the worker remembers, the oldest forgotten first.
const REMEMBERED_DELIVERIES: usize = 1024;

/// The deliveries a session took, by `deliveryId`, with what became of each. The core cannot
/// always tell whether the session host read a delivery, so it may offer one again; the agent
/// still gets the turn once. A delivery no session took, or one its session reports as unwritten,
/// is not remembered. The memory lasts as long as the session host runs, also across a program
/// that takes over in place.
#[derive(Default)]
pub(super) struct Performed {
    order: VecDeque<String>,
    known: HashMap<String, Option<TurnReport>>,
}

impl Performed {
    /// What `carried` gave, in the same order.
    pub(super) fn from_carried(carried: Vec<(String, Option<TurnReport>)>) -> Self {
        Self {
            order: carried.iter().map(|(id, _)| id.clone()).collect(),
            known: carried.into_iter().collect(),
        }
    }

    /// Everything remembered, oldest first, for the next program.
    pub(super) fn carried(&self) -> Vec<(String, Option<TurnReport>)> {
        let ids = self.order.iter();
        ids.map(|id| (id.clone(), self.report(id))).collect()
    }

    pub(super) fn contains(&self, delivery_id: &str) -> bool {
        self.known.contains_key(delivery_id)
    }

    /// What became of the delivery's turn; none while it waits.
    pub(super) fn report(&self, delivery_id: &str) -> Option<TurnReport> {
        self.known.get(delivery_id)?.clone()
    }

    /// Keeps what became of the delivery's turn, also of one an earlier session host left.
    pub(super) fn ended(&mut self, report: TurnReport) {
        self.remember(&report.id);
        self.known.insert(report.id.clone(), Some(report));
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
    use lervo_session_core::ports::{TurnOutcome, TurnReport};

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
        assert_eq!(performed.report("call_1"), None);
        let written = TurnReport {
            id: "call_1".to_owned(),
            session: Some("ses_arin".to_owned()),
            outcome: TurnOutcome::Written,
        };
        performed.ended(written.clone());
        performed.remember("call_1");
        assert_eq!(performed.report("call_1"), Some(written));
        assert_eq!(performed.order.len(), 1);
    }

    #[test]
    fn goes_on_in_the_next_program_as_it_was() {
        let mut performed = Performed::default();
        performed.remember("call_waiting");
        performed.ended(TurnReport {
            id: "call_written".to_owned(),
            session: Some("ses_arin".to_owned()),
            outcome: TurnOutcome::Written,
        });
        let next = Performed::from_carried(performed.carried());
        assert_eq!(next.order, performed.order);
        assert_eq!(next.known, performed.known);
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
