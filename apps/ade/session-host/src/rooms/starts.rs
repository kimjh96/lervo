//! Agents whose sessions fail at start (Lervo ADE rooms, "A session that fails at start"). The
//! delivery worker remembers which agent each session it gave a turn belongs to and which
//! conversation's mention set the session off, so a run that failed at start can name its agent
//! there, with its failures in a row.

use std::collections::{HashMap, VecDeque};

use lervo_session_core::ports::RoomDelivery;

/// Sessions the worker remembers, the oldest forgotten first.
const REMEMBERED_SESSIONS: usize = 256;

/// The agent a session belongs to, by workspace and agent ID.
type Agent = (String, String);

/// What the worker knows of a session it gave a turn.
struct Taken {
    agent: Agent,
    /// The session whose mention set off the first turn the session took since its last start
    /// failure.
    source_session_id: Option<String>,
    /// Whether the next turn the session takes names the source again: none yet, or the last
    /// run failed at start.
    fresh: bool,
}

/// A session that failed at start, as the conversation that mentioned its agent hears of it.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct StartFailure {
    pub agent_id: String,
    pub source_session_id: Option<String>,
    /// Start failures of the agent in a row in that conversation, this one included.
    pub attempts: u32,
}

/// The worker's memory of sessions and of each agent's start failures in a row. It lasts as
/// long as the session host runs.
#[derive(Default)]
pub(crate) struct Starts {
    sessions: HashMap<String, Taken>,
    order: VecDeque<String>,
    attempts: HashMap<Agent, u32>,
}

impl Starts {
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
                agent: (delivery.workspace_id.clone(), delivery.agent_id.clone()),
                source_session_id: None,
                fresh: true,
            });
        if taken.fresh {
            taken.source_session_id = delivery.source_session_id.clone();
            taken.fresh = false;
        }
    }

    /// Records that `session` failed at start. None for a session that took no delivery, such
    /// as one the owner opened: only its own conversation shows the failure.
    pub(crate) fn failed(&mut self, session: &str) -> Option<StartFailure> {
        let taken = self.sessions.get_mut(session)?;
        taken.fresh = true;
        let attempts = self.attempts.entry(taken.agent.clone()).or_default();
        *attempts = attempts.saturating_add(1);
        Some(StartFailure {
            agent_id: taken.agent.1.clone(),
            source_session_id: taken.source_session_id.clone(),
            attempts: *attempts,
        })
    }

    /// Records that the provider of `session` worked, which ends its agent's failures in a row.
    pub(crate) fn succeeded(&mut self, session: &str) {
        if let Some(taken) = self.sessions.get(session) {
            self.attempts.remove(&taken.agent);
        }
    }
}

#[cfg(test)]
mod tests {
    use lervo_session_core::ports::RoomDelivery;

    use super::{StartFailure, Starts};

    fn to_haru(delivery_id: &str, source: &str) -> RoomDelivery {
        RoomDelivery {
            delivery_id: delivery_id.to_owned(),
            workspace_id: "wks_room".to_owned(),
            agent_id: "agt_haru".to_owned(),
            session_id: None,
            source_session_id: Some(source.to_owned()),
            text: String::new(),
        }
    }

    fn failure(source: &str, attempts: u32) -> Option<StartFailure> {
        Some(StartFailure {
            agent_id: "agt_haru".to_owned(),
            source_session_id: Some(source.to_owned()),
            attempts,
        })
    }

    #[test]
    fn counts_an_agents_start_failures_in_a_row_and_names_the_mention_that_set_each_off() {
        let mut starts = Starts::default();
        starts.took("ses_haru", &to_haru("dlv_1", "ses_lead"));
        starts.took("ses_haru", &to_haru("dlv_2", "ses_other"));
        assert_eq!(starts.failed("ses_haru"), failure("ses_lead", 1));
        // The next mention starts the session again, from another conversation's turn.
        starts.took("ses_haru", &to_haru("dlv_3", "ses_other"));
        assert_eq!(starts.failed("ses_haru"), failure("ses_other", 2));
    }

    #[test]
    fn forgets_the_failures_once_the_provider_worked() {
        let mut starts = Starts::default();
        starts.took("ses_haru", &to_haru("dlv_1", "ses_lead"));
        starts.failed("ses_haru");
        starts.took("ses_haru", &to_haru("dlv_2", "ses_lead"));
        starts.succeeded("ses_haru");
        starts.took("ses_haru", &to_haru("dlv_3", "ses_lead"));
        assert_eq!(starts.failed("ses_haru"), failure("ses_lead", 1));
    }

    #[test]
    fn knows_nothing_of_a_session_that_took_no_delivery() {
        let mut starts = Starts::default();
        assert_eq!(starts.failed("ses_owner"), None);
        starts.succeeded("ses_owner");
    }
}
