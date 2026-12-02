//! When the session host asks an unreachable core again on its own (core-link protocol, "Failure
//! meaning"). A command that found the resident process gone has no one to ask again: the
//! interface loaded its lists once and shows the failure. It decides only; the link asks.

use std::time::{Duration, Instant};

/// The waits before each new try to reach the core.
pub(crate) const DELAYS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
];

/// The waits of one that starts with a try at once.
pub(crate) const WAKE_DELAYS: [Duration; 4] = [
    Duration::ZERO,
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
];

/// How long after a revival that reached the core the next one may start. Reaching the core
/// makes the interface load its lists, and a core that those loads end would otherwise be
/// started again by each failure it causes.
const REST: Duration = Duration::from_secs(60);

/// Whether a revival runs, and when the last one reached the core.
#[derive(Default)]
pub(crate) struct Reviving {
    running: bool,
    /// Whether the one that runs is the session host's start, which is the first wake.
    starting: bool,
    woken: bool,
    reached: Option<Instant>,
}

impl Reviving {
    /// Whether to start a revival: one at a time, and none while the last success is recent.
    pub(crate) fn begin(&mut self, now: Instant) -> bool {
        let resting = self
            .reached
            .is_some_and(|at| now.saturating_duration_since(at) < REST);
        if self.running || resting {
            return false;
        }
        self.running = true;
        true
    }

    /// How long to wait before starting a core that ended: none unless the last success is
    /// recent. `None` while a revival runs, which starts it too.
    pub(crate) fn begin_after(&mut self, now: Instant) -> Option<Duration> {
        if self.running {
            return None;
        }
        self.running = true;
        self.starting = !self.woken;
        self.woken = true;
        let since = |at| REST.saturating_sub(now.saturating_duration_since(at));
        Some(self.reached.map_or(Duration::ZERO, since))
    }

    /// Records how the revival ended: whether the core answered. The session host's own start
    /// is no revival, so a core that ends soon after it is started again at once.
    pub(crate) fn end(&mut self, reached: bool, now: Instant) {
        self.running = false;
        let starting = std::mem::take(&mut self.starting);
        if reached && !starting {
            self.reached = Some(now);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::{REST, Reviving};

    #[test]
    fn runs_one_revival_at_a_time_and_rests_after_one_that_reached_the_core() {
        let start = Instant::now();
        let mut reviving = Reviving::default();
        assert!(reviving.begin(start));
        assert!(!reviving.begin(start), "one at a time");
        reviving.end(false, start);
        assert!(
            reviving.begin(start),
            "a core never reached may be tried again"
        );
        reviving.end(true, start);
        assert!(
            !reviving.begin(start + REST / 2),
            "a core that its own loads end is not started in a loop"
        );
        assert!(reviving.begin(start + REST));
    }

    #[test]
    fn starts_a_core_again_at_once_and_then_once_a_minute() {
        let start = Instant::now();
        let mut reviving = Reviving::default();
        assert_eq!(reviving.begin_after(start), Some(Duration::ZERO));
        assert_eq!(reviving.begin_after(start), None, "one at a time");
        reviving.end(true, start);
        // The core ends right after the session host's start, and again after that.
        assert_eq!(reviving.begin_after(start), Some(Duration::ZERO));
        reviving.end(true, start);
        assert_eq!(reviving.begin_after(start + REST / 4), Some(REST * 3 / 4));
    }
}
