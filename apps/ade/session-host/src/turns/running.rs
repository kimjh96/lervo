//! Which turn of each session runs now and how far it reached the provider (core link, "Turns the
//! core starts"). This is never saved: a session host that starts again runs no turn.

use std::collections::BTreeMap;
use std::sync::atomic::Ordering;

use super::Turns;

/// How far a running turn reached its provider.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Reach {
    /// The core is asked for what starts it, so the provider has nothing.
    Asked,
    /// It is being written, and the provider may have part of it.
    Writing,
    /// The provider has it.
    Given,
}

impl Turns {
    /// Records whether the session's turn runs in its provider.
    pub(crate) fn runs(&self, session: &str, runs: bool) {
        self.running.send_modify(|running| {
            if runs {
                running
                    .entry(session.to_owned())
                    .or_insert_with(|| (self.next(), Reach::Given))
                    .1 = Reach::Given;
            } else {
                running.remove(session);
            }
        });
    }

    /// Records that the session's turn runs while the core is asked for what starts it, before
    /// the provider has anything.
    pub(crate) fn runs_ahead(&self, session: &str) {
        self.running.send_modify(|running| {
            running
                .entry(session.to_owned())
                .or_insert_with(|| (self.next(), Reach::Asked));
        });
    }

    /// Records that what starts the session's turn is being written to the provider, which may
    /// take long when the provider does not read it.
    pub(crate) fn writes(&self, session: &str) {
        self.running.send_modify(|running| {
            if let Some((_, reach)) = running.get_mut(session)
                && *reach == Reach::Asked
            {
                *reach = Reach::Writing;
            }
        });
    }

    fn next(&self) -> u64 {
        self.started.fetch_add(1, Ordering::Relaxed)
    }

    /// The session's turn that runs now, told from every other.
    pub(crate) fn turn(&self, session: &str) -> Option<u64> {
        self.running.borrow().get(session).map(|(turn, _)| *turn)
    }

    /// Whether the provider has the session's turn `turn`.
    pub(crate) fn given(&self, session: &str, turn: u64) -> bool {
        self.running.borrow().get(session) == Some(&(turn, Reach::Given))
    }

    /// Whether the provider has the session's turn `turn`, or any part of it: only ending the
    /// provider takes back what it is being written.
    pub(crate) fn in_provider(&self, session: &str, turn: u64) -> bool {
        self.running
            .borrow()
            .get(session)
            .is_some_and(|(running, reach)| *running == turn && *reach != Reach::Asked)
    }

    /// Resolves once the session's turn `turn` no longer runs.
    pub(crate) async fn ended(&self, session: &str, turn: u64) {
        let mut running = self.running.subscribe();
        let over = |running: &BTreeMap<_, (u64, Reach)>| {
            running.get(session).map(|(running, _)| *running) != Some(turn)
        };
        // The sender lives as long as this.
        let _ = running.wait_for(over).await;
    }

    pub(crate) fn running(&self) -> Vec<String> {
        self.running.borrow().keys().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    // A failing setup step should stop the test at once, so this test module may unwrap.
    #![allow(clippy::unwrap_used)]

    use std::sync::Arc;

    use super::Turns;

    fn open(directory: &tempfile::TempDir) -> Arc<Turns> {
        let (turns, unreadable) = Turns::open(directory.path().join("turns.json"));
        assert!(!unreadable);
        Arc::new(turns)
    }

    #[tokio::test]
    async fn tells_when_one_turn_ended_whatever_starts_next() {
        let directory = tempfile::tempdir().unwrap();
        let turns = open(&directory);
        turns.runs_ahead("ses_a");
        let first = turns.turn("ses_a").unwrap();
        assert!(!turns.given("ses_a", first), "the provider has nothing yet");
        assert!(!turns.in_provider("ses_a", first));
        turns.writes("ses_a");
        assert!(!turns.given("ses_a", first), "it is still on its way");
        assert!(
            turns.in_provider("ses_a", first),
            "the provider may have part of it"
        );
        turns.runs("ses_a", true);
        assert!(turns.given("ses_a", first), "the same turn");
        turns.writes("ses_a");
        assert!(turns.given("ses_a", first), "nothing goes back");
        let waiting = Arc::clone(&turns);
        let ended = tokio::spawn(async move { waiting.ended("ses_a", first).await });
        tokio::task::yield_now().await;
        turns.runs("ses_b", true);
        tokio::task::yield_now().await;
        assert!(!ended.is_finished());
        turns.runs("ses_a", false);
        turns.runs("ses_a", true);
        ended.await.unwrap();
        turns.ended("ses_a", first).await;
    }

    #[test]
    fn knows_which_turns_run() {
        let directory = tempfile::tempdir().unwrap();
        let turns = open(&directory);
        turns.runs("ses_b", true);
        turns.runs("ses_a", true);
        let first = turns.turn("ses_a");
        turns.runs("ses_a", true);
        assert_eq!(turns.turn("ses_a"), first, "still the same turn");
        turns.runs("ses_b", false);
        assert_eq!(turns.running(), ["ses_a"]);
        assert_eq!(turns.turn("ses_b"), None);
        turns.runs("ses_a", false);
        turns.runs("ses_a", true);
        assert_ne!(turns.turn("ses_a"), first);
    }
}
