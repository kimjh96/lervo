//! Which of the owner's stops came after a message arrived. The owner's next words lift a stop when
//! they arrive, so a message that waited behind the stop cannot ask whether the session is stopped
//! when the session gets to it: the words after it may have lifted the stop by then (core link,
//! "Turns the core starts": a message that waits when the owner presses Stop is not written).

use std::collections::BTreeMap;

/// How many sessions' last stops are kept. One forgotten only lets a message that waited since
/// before that many other stops fall back to whether its session is stopped now.
const KEPT: usize = 1024;

/// The stops of this session host's life, numbered in the order they came.
#[derive(Default)]
pub(super) struct StopMarks {
    /// How many stops came so far.
    made: u64,
    /// The number of each session's last stop.
    last: BTreeMap<String, u64>,
}

impl StopMarks {
    /// Numbers a stop of the session.
    pub(super) fn stopped(&mut self, session: &str) {
        self.made += 1;
        self.last.insert(session.to_owned(), self.made);
        if self.last.len() > KEPT
            && let Some(oldest) = self.oldest()
        {
            self.last.remove(&oldest);
        }
    }

    /// What a message that arrives now keeps, to ask later whether a stop came after it.
    pub(super) fn mark(&self) -> u64 {
        self.made
    }

    /// Whether the session was stopped after a message that kept `mark` arrived.
    pub(super) fn stopped_after(&self, session: &str, mark: u64) -> bool {
        self.last.get(session).is_some_and(|last| *last > mark)
    }

    fn oldest(&self) -> Option<String> {
        let oldest = self.last.iter().min_by_key(|(_, number)| **number);
        oldest.map(|(session, _)| session.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::{KEPT, StopMarks};

    #[test]
    fn tells_a_stop_after_a_message_from_one_before_it_in_its_own_session() {
        let mut marks = StopMarks::default();
        marks.stopped("ses_a");
        let arrived = marks.mark();
        assert!(
            !marks.stopped_after("ses_a", arrived),
            "the stop came first"
        );
        marks.stopped("ses_b");
        assert!(!marks.stopped_after("ses_a", arrived), "another session's");
        marks.stopped("ses_a");
        assert!(marks.stopped_after("ses_a", arrived));
    }

    #[test]
    fn forgets_the_session_stopped_longest_ago_past_its_bound() {
        let mut marks = StopMarks::default();
        for session in 0..=KEPT {
            marks.stopped(&format!("ses_{session}"));
        }
        assert!(!marks.stopped_after("ses_0", 0), "forgotten");
        assert!(marks.stopped_after("ses_1", 0));
        assert_eq!(marks.last.len(), KEPT);
    }
}
