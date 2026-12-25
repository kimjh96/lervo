//! When a native session rests, and when it has rested long enough that its provider ends (Lervo
//! ADE sessions, "Idle sessions"). The actor asks the provider to end, as a stop does, once
//! `Rest::over` completes.

use std::pin::Pin;
use std::time::Duration;

use tokio::time::{Instant, Sleep, sleep};

/// How long a session no one shows and no work holds keeps its provider running. Each provider
/// process holds about 150 MB; reopening the conversation resumes the session, and a mention joins
/// the agent again.
pub(super) const IDLE_STOP: Duration = Duration::from_secs(10 * 60);

/// What keeps a session from resting, as the actor sees it before it waits again.
#[derive(Clone, Copy, Default)]
pub(super) struct Holds {
    /// The provider was asked to end already.
    pub(super) stopped: bool,
    /// A client shows the session as its own conversation or terminal.
    pub(super) attended: bool,
    pub(super) in_turn: bool,
    /// Background work the provider reported, within its hold.
    pub(super) background: bool,
    /// A question waits for the person.
    pub(super) needs_user: bool,
    /// A delivered turn waits for the running one.
    pub(super) waiting: bool,
    /// What the owner wrote while a turn was being stopped.
    pub(super) held: bool,
}

impl Holds {
    fn rest(self) -> bool {
        let Self {
            stopped,
            attended,
            in_turn,
            background,
            needs_user,
            waiting,
            held,
        } = self;
        !(stopped || attended || in_turn || background || needs_user || waiting || held)
    }

    /// Whether the session has work that ending its provider would cut, whoever shows it: what
    /// keeps a session from resting, apart from being shown and from a stop already asked for.
    pub(super) fn occupied(self) -> bool {
        self.in_turn || self.background || self.needs_user || self.waiting || self.held
    }
}

/// The rest a session is in: armed while nothing holds it, from the moment the last hold went.
pub(super) struct Rest {
    timer: Pin<Box<Sleep>>,
    armed: bool,
}

impl Rest {
    pub(super) fn new() -> Self {
        Self {
            timer: Box::pin(sleep(IDLE_STOP)),
            armed: false,
        }
    }

    /// Notes what holds the session now. A rest that starts now is over `IDLE_STOP` later; any
    /// hold ends it, so the next rest counts from its own start.
    pub(super) fn note(&mut self, holds: Holds) {
        let rests = holds.rest();
        if rests && !self.armed {
            self.timer.as_mut().reset(Instant::now() + IDLE_STOP);
        }
        self.armed = rests;
    }

    /// Completes once the session has rested `IDLE_STOP` without a hold; never while it does not
    /// rest. Each rest is over once.
    pub(super) async fn over(&mut self) {
        if !self.armed {
            return std::future::pending().await;
        }
        self.timer.as_mut().await;
        self.armed = false;
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use tokio::time::{advance, timeout};

    use super::{Holds, IDLE_STOP, Rest};

    const MOMENT: Duration = Duration::from_millis(1);

    /// Whether the rest is over within `within` of paused time.
    async fn over_within(rest: &mut Rest, within: Duration) -> bool {
        timeout(within, rest.over()).await.is_ok()
    }

    #[test]
    fn counts_as_occupied_only_with_work_that_ending_the_provider_would_cut() {
        assert!(!Holds::default().occupied());
        let shown_or_stopping = [
            Holds {
                stopped: true,
                ..Holds::default()
            },
            Holds {
                attended: true,
                ..Holds::default()
            },
        ];
        for hold in shown_or_stopping {
            assert!(!hold.occupied());
        }
        let work = [
            Holds {
                in_turn: true,
                ..Holds::default()
            },
            Holds {
                background: true,
                ..Holds::default()
            },
            Holds {
                needs_user: true,
                ..Holds::default()
            },
            Holds {
                waiting: true,
                ..Holds::default()
            },
            Holds {
                held: true,
                ..Holds::default()
            },
        ];
        for hold in work {
            assert!(hold.occupied());
        }
    }

    #[test]
    fn rests_for_ten_minutes() {
        assert_eq!(IDLE_STOP, Duration::from_secs(600));
    }

    #[tokio::test(start_paused = true)]
    async fn is_over_ten_minutes_after_the_session_started_to_rest() {
        let mut rest = Rest::new();
        rest.note(Holds::default());
        assert!(!over_within(&mut rest, IDLE_STOP - MOMENT).await);
        assert!(over_within(&mut rest, MOMENT).await);
        // Once: the provider was asked to end, and the rest is not over again.
        assert!(!over_within(&mut rest, IDLE_STOP * 2).await);
    }

    #[tokio::test(start_paused = true)]
    async fn counts_again_from_the_end_of_a_turn() {
        let mut rest = Rest::new();
        rest.note(Holds::default());
        advance(IDLE_STOP - MOMENT * 10).await;
        let turn = Holds {
            in_turn: true,
            ..Holds::default()
        };
        rest.note(turn);
        assert!(!over_within(&mut rest, IDLE_STOP).await);
        rest.note(Holds::default());
        // Resting again before and after a note that nothing changed keeps the same start.
        assert!(!over_within(&mut rest, IDLE_STOP / 2).await);
        rest.note(Holds::default());
        assert!(!over_within(&mut rest, IDLE_STOP / 2 - MOMENT).await);
        assert!(over_within(&mut rest, MOMENT).await);
    }

    #[tokio::test(start_paused = true)]
    async fn is_never_over_while_anything_holds_the_session() {
        let holds = [
            Holds {
                stopped: true,
                ..Holds::default()
            },
            Holds {
                attended: true,
                ..Holds::default()
            },
            Holds {
                in_turn: true,
                ..Holds::default()
            },
            Holds {
                background: true,
                ..Holds::default()
            },
            Holds {
                needs_user: true,
                ..Holds::default()
            },
            Holds {
                waiting: true,
                ..Holds::default()
            },
            Holds {
                held: true,
                ..Holds::default()
            },
        ];
        for hold in holds {
            let mut rest = Rest::new();
            rest.note(hold);
            assert!(!over_within(&mut rest, IDLE_STOP * 3).await);
        }
    }
}
