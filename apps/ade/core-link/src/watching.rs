//! Which resident process watches the interface's lists for this session host, and when the
//! interface must reload them (core-link protocol, `changes.watch`). It decides only; the link
//! asks, and reports what this says.

use std::time::{Duration, Instant};

/// How long a watch must have run before its loss is reported. The report makes the interface
/// reload, which starts the next resident process, which watches again; a process that cannot
/// stay up would otherwise be started in a loop by its own ends.
const SETTLED: Duration = Duration::from_secs(60);

/// The resident process asked to watch, by its generation, and since when its watch runs.
#[derive(Default)]
pub(crate) struct Watching {
    asked: Option<u64>,
    armed: Option<Instant>,
}

impl Watching {
    /// Whether to ask the process of `generation` to watch: once per process.
    pub(crate) fn ask(&mut self, generation: u64) -> bool {
        if self.asked == Some(generation) {
            return false;
        }
        self.asked = Some(generation);
        self.armed = None;
        true
    }

    /// Whether the process of `generation` is the one asked last, whose reports count.
    pub(crate) fn watches(&self, generation: u64) -> bool {
        self.asked == Some(generation)
    }

    /// Records the answer to the ask. True when the watch runs from `now`: what the interface
    /// read before it may be stale, so every list reloads once. A refusal lets the next
    /// advertisement ask again.
    pub(crate) fn answered(&mut self, generation: u64, armed: bool, now: Instant) -> bool {
        if self.asked != Some(generation) {
            return false;
        }
        if armed {
            self.armed = Some(now);
        } else {
            self.asked = None;
        }
        armed
    }

    /// Records that the process of `generation` ended. True when a watch the interface relied on
    /// went with it, so every list reloads once and the next process watches.
    pub(crate) fn ended(&mut self, generation: u64, now: Instant) -> bool {
        if self.asked != Some(generation) {
            return false;
        }
        self.asked = None;
        self.armed
            .take()
            .is_some_and(|since| now.saturating_duration_since(since) >= SETTLED)
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::{SETTLED, Watching};

    #[test]
    fn asks_each_process_once_and_again_after_a_refusal() {
        let now = Instant::now();
        let mut watching = Watching::default();
        assert!(watching.ask(1));
        assert!(!watching.ask(1), "one ask per process");
        assert!(!watching.answered(1, false, now), "a refusal arms nothing");
        assert!(watching.ask(1), "the next advertisement asks again");
        assert!(watching.answered(1, true, now));
        assert!(!watching.ask(1));
        assert!(watching.ask(2), "a new process is asked");
        assert!(
            !watching.answered(1, true, now),
            "a late answer of the process before arms nothing"
        );
    }

    #[test]
    fn reports_the_loss_of_a_settled_watch_only() {
        let start = Instant::now();
        let mut watching = Watching::default();
        watching.ask(1);
        watching.answered(1, true, start);
        assert!(
            !watching.ended(1, start + Duration::from_secs(5)),
            "a process that cannot stay up is not restarted by its own end"
        );
        assert!(watching.ask(1), "its successor is asked");

        watching.ask(2);
        watching.answered(2, true, start);
        assert!(
            !watching.ended(1, start + SETTLED),
            "not the watching process"
        );
        assert!(watching.ended(2, start + SETTLED));
        assert!(!watching.ended(2, start + SETTLED), "reported once");

        watching.ask(3);
        assert!(
            !watching.ended(3, start + SETTLED * 2),
            "a watch that never armed loses nothing"
        );
    }
}
