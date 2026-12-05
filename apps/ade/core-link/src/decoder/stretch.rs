//! How long reading the provider's output may take, and the notices a stretch of slow or failed
//! reading shows (ADE core link, "Requests and responses"). Under load the resident process can
//! answer a chunk long after the usual deadline. Until 2026-12-05 the session host gave up after
//! 30 s: the late answer was dropped with what it decoded, the rest of the output went unread, and
//! every chunk added "Lervo could not read part of the agent's output" (pli_eaaa1a59).

use std::time::Duration;

use lervo_session_core::ports::Decoded;
use lervo_session_core::transcript::{Content, Input};

/// How long reading one chunk of output takes before it counts as slow, and how long one read of
/// the provider's output waits for answers in all. Waiting is the retry: the resident process
/// already holds the chunk, so sending it again would decode it twice. While a read waits, the
/// session's other commands, such as opening the conversation or sending a message, wait behind
/// it, so the whole read shares one budget, and a chunk after the budget waits as long as before:
/// up to `slow` more each, so the budget is not a limit on a read of many chunks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
///
/// `quiet` is how long a turn whose output was lost for good may stay without output before it
/// counts as ended. The lost output may have held the turn's end, and a turn kept for it forever
/// would hold its delivered turns forever.
pub struct OutputPatience {
    pub slow: Duration,
    pub most: Duration,
    pub quiet: Duration,
}

impl Default for OutputPatience {
    fn default() -> Self {
        Self {
            slow: Duration::from_secs(30),
            most: Duration::from_secs(2 * 60),
            quiet: Duration::from_secs(10 * 60),
        }
    }
}

impl OutputPatience {
    /// How long the next chunk's answer is waited for, once the read already waited `spent`: what
    /// is left of the budget, and never less than the usual deadline.
    pub(super) fn next_wait(self, spent: Duration) -> Duration {
        self.most.saturating_sub(spent).max(self.slow)
    }
}

/// What the decoder told of the stretch it is in: since the last answer within `slow`, at most
/// one notice that reading was slow; since the last answer, at most one that it failed.
#[derive(Debug, Default)]
pub(super) struct Stretch {
    told_slow: bool,
    told_failed: bool,
}

impl Stretch {
    /// An answer came, slowly or not; the notice to show with it, if this stretch has none yet.
    pub(super) fn answered(&mut self, slow: bool) -> Option<Decoded> {
        self.told_failed = false;
        if !slow {
            self.told_slow = false;
            return None;
        }
        (!std::mem::replace(&mut self.told_slow, true)).then(|| notice("core_decoding_slow"))
    }

    /// Reading failed; whether to show it, which only the stretch's first failure does.
    pub(super) fn failed(&mut self) -> bool {
        !std::mem::replace(&mut self.told_failed, true)
    }
}

fn notice(code: &str) -> Decoded {
    Decoded::Conversation(Input::Item {
        content: Content::LervoNotice {
            code: code.to_owned(),
            parameters: Default::default(),
        },
        created_at_ms: super::answer::now_ms(),
    })
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{OutputPatience, Stretch};

    #[test]
    fn shares_one_budget_across_a_read_and_waits_as_usual_once_it_is_spent() {
        let patience = OutputPatience::default();
        assert_eq!(patience.next_wait(Duration::ZERO), Duration::from_secs(120));
        assert_eq!(
            patience.next_wait(Duration::from_secs(100)),
            Duration::from_secs(30)
        );
        assert_eq!(
            patience.next_wait(Duration::from_secs(70)),
            Duration::from_secs(50)
        );
        assert_eq!(
            patience.next_wait(Duration::from_secs(600)),
            Duration::from_secs(30)
        );
    }

    #[test]
    fn tells_one_slow_reading_per_stretch_and_one_failure_until_an_answer() {
        let mut stretch = Stretch::default();
        assert!(stretch.answered(true).is_some());
        assert!(stretch.answered(true).is_none());
        // An answer in time ends the stretch, so the next slow one is told again.
        assert!(stretch.answered(false).is_none());
        assert!(stretch.answered(true).is_some());
        assert!(stretch.failed());
        assert!(!stretch.failed());
        assert!(stretch.answered(false).is_none());
        assert!(stretch.failed());
    }
}
