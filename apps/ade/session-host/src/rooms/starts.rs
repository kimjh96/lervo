//! Agents whose sessions fail at start (Lervo ADE rooms, "A session that fails at start"). The
//! delivery worker remembers which deliveries each session took, so that a run whose turns all
//! failed before one succeeded can name its agent and the conversation that mentioned it, and so
//! that the turns it took are tried again only until the agent failed `HOLD_AFTER` times in a
//! row. A delivery the agent never had, which only a new mention sets off, is always tried.

use std::collections::{HashMap, HashSet, VecDeque};

use lervo_session_core::ports::RoomDelivery;

/// Start failures in a row after which the deliveries the agent's failed sessions took are no
/// longer tried again.
pub(crate) const HOLD_AFTER: u32 = 3;
/// Sessions whose deliveries the worker remembers, the oldest forgotten first.
const REMEMBERED_SESSIONS: usize = 256;
/// Deliveries a failing agent's sessions took that the worker remembers, the oldest forgotten
/// first.
const REMEMBERED_TRIED: usize = 64;

/// The agent a session belongs to, by workspace and agent ID.
type Agent = (String, String);

/// What a session took from the worker.
struct Taken {
    agent: Agent,
    /// The session whose mention set off the first delivery the session took.
    source_session_id: Option<String>,
    /// The deliveries the session took since its last start failure, oldest first.
    deliveries: Vec<String>,
}

/// An agent's start failures since its last turn that succeeded.
#[derive(Default)]
struct Failing {
    attempts: u32,
    tried: VecDeque<String>,
    known: HashSet<String>,
}

impl Failing {
    fn remember(&mut self, delivery_id: String) {
        if !self.known.insert(delivery_id.clone()) {
            return;
        }
        self.tried.push_back(delivery_id);
        if self.tried.len() > REMEMBERED_TRIED
            && let Some(oldest) = self.tried.pop_front()
        {
            self.known.remove(&oldest);
        }
    }
}

/// A session that failed at start, as the conversation that mentioned its agent hears of it.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct StartFailure {
    pub agent_id: String,
    pub source_session_id: Option<String>,
    /// Start failures of the agent in a row, this one included.
    pub attempts: u32,
    /// Whether the deliveries the agent's failed sessions took are no longer tried again.
    pub held: bool,
    /// The deliveries the failed session took, which the agent never answered.
    pub deliveries: Vec<String>,
}

/// The worker's memory of sessions and failing agents. It lasts as long as the session host runs.
#[derive(Default)]
pub(crate) struct Starts {
    sessions: HashMap<String, Taken>,
    order: VecDeque<String>,
    failing: HashMap<Agent, Failing>,
}

impl Starts {
    /// Whether the delivery waits for a new mention: its agent failed at start `HOLD_AFTER`
    /// times in a row, and a session of the agent already took it and failed.
    pub(crate) fn holds(&self, delivery: &RoomDelivery) -> bool {
        self.failing
            .get(&agent_of(delivery))
            .is_some_and(|failing| {
                failing.attempts >= HOLD_AFTER && failing.known.contains(&delivery.delivery_id)
            })
    }

    /// Records that `session` took the delivery.
    pub(crate) fn took(&mut self, session: &str, delivery: &RoomDelivery) {
        if !self.sessions.contains_key(session) {
            self.order.push_back(session.to_owned());
            if self.order.len() > REMEMBERED_SESSIONS
                && let Some(oldest) = self.order.pop_front()
            {
                self.sessions.remove(&oldest);
            }
        }
        let taken = self
            .sessions
            .entry(session.to_owned())
            .or_insert_with(|| Taken {
                agent: agent_of(delivery),
                source_session_id: None,
                deliveries: Vec::new(),
            });
        if taken.deliveries.is_empty() {
            taken.source_session_id = delivery.source_session_id.clone();
        }
        // A session that already succeeded hears no more of its first turn, so what it takes is
        // bounded here rather than cleared at a failure.
        if !taken.deliveries.contains(&delivery.delivery_id) {
            if taken.deliveries.len() >= REMEMBERED_TRIED {
                taken.deliveries.remove(0);
            }
            taken.deliveries.push(delivery.delivery_id.clone());
        }
    }

    /// Records that `session` failed at start. None for a session that took no delivery, such
    /// as one the owner opened: only its own conversation shows the failure.
    pub(crate) fn failed(&mut self, session: &str) -> Option<StartFailure> {
        let taken = self.sessions.get_mut(session)?;
        let deliveries = std::mem::take(&mut taken.deliveries);
        let failing = self.failing.entry(taken.agent.clone()).or_default();
        failing.attempts = failing.attempts.saturating_add(1);
        for delivery in &deliveries {
            failing.remember(delivery.clone());
        }
        Some(StartFailure {
            agent_id: taken.agent.1.clone(),
            source_session_id: taken.source_session_id.clone(),
            attempts: failing.attempts,
            held: failing.attempts >= HOLD_AFTER,
            deliveries,
        })
    }

    /// Records that a turn of `session` succeeded, which ends its agent's failures.
    pub(crate) fn succeeded(&mut self, session: &str) {
        if let Some(taken) = self.sessions.get_mut(session) {
            taken.deliveries.clear();
            self.failing.remove(&taken.agent);
        }
    }
}

fn agent_of(delivery: &RoomDelivery) -> Agent {
    (delivery.workspace_id.clone(), delivery.agent_id.clone())
}

#[cfg(test)]
mod tests {
    use lervo_session_core::ports::RoomDelivery;

    use super::{HOLD_AFTER, Starts};

    fn to_haru(delivery_id: &str) -> RoomDelivery {
        RoomDelivery {
            delivery_id: delivery_id.to_owned(),
            workspace_id: "wks_room".to_owned(),
            agent_id: "agt_haru".to_owned(),
            session_id: None,
            source_session_id: Some("ses_lead".to_owned()),
            text: String::new(),
        }
    }

    #[test]
    fn holds_what_a_failing_agent_took_after_repeated_start_failures_until_a_new_mention() {
        let mut starts = Starts::default();
        for attempt in 1..=HOLD_AFTER {
            assert!(!starts.holds(&to_haru("dlv_1")));
            starts.took("ses_haru", &to_haru("dlv_1"));
            starts.took("ses_haru", &to_haru("dlv_2"));
            let failure = starts.failed("ses_haru").unwrap();
            assert_eq!(failure.attempts, attempt);
            assert_eq!(failure.held, attempt == HOLD_AFTER);
            assert_eq!(failure.agent_id, "agt_haru");
            assert_eq!(failure.source_session_id.as_deref(), Some("ses_lead"));
            assert_eq!(failure.deliveries, ["dlv_1", "dlv_2"]);
        }
        assert!(starts.holds(&to_haru("dlv_1")));
        assert!(starts.holds(&to_haru("dlv_2")));
        // The next mention is a delivery the agent never had.
        assert!(!starts.holds(&to_haru("dlv_3")));
        // Another agent's deliveries are its own.
        let mut other = to_haru("dlv_1");
        other.agent_id = "agt_noel".to_owned();
        assert!(!starts.holds(&other));
    }

    #[test]
    fn forgets_the_failures_once_a_turn_succeeds() {
        let mut starts = Starts::default();
        for _ in 0..HOLD_AFTER {
            starts.took("ses_haru", &to_haru("dlv_1"));
            starts.failed("ses_haru");
        }
        starts.took("ses_haru", &to_haru("dlv_3"));
        starts.succeeded("ses_haru");
        assert!(!starts.holds(&to_haru("dlv_1")));
        starts.took("ses_haru", &to_haru("dlv_4"));
        assert_eq!(starts.failed("ses_haru").unwrap().attempts, 1);
    }

    #[test]
    fn knows_nothing_of_a_session_that_took_no_delivery() {
        let mut starts = Starts::default();
        assert_eq!(starts.failed("ses_owner"), None);
        starts.succeeded("ses_owner");
    }
}
