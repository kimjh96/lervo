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

/// How long after a revival that reached the core the next one may start. Reaching the core
/// makes the interface load its lists, and a core that those loads end would otherwise be
/// started again by each failure it causes.
const REST: Duration = Duration::from_secs(60);

/// Whether a revival runs, and when the last one reached the core.
#[derive(Default)]
pub(crate) struct Reviving {
    running: bool,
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

    /// Records how the revival ended: whether the core answered.
    pub(crate) fn end(&mut self, reached: bool, now: Instant) {
        self.running = false;
        if reached {
            self.reached = Some(now);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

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
}
