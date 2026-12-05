//! How long reading the provider's output may take, and the notices a stretch of slow or failed
//! reading shows (ADE core link, "Requests and responses"). Under load the resident process can
//! answer a chunk long after the usual deadline. Until 2026-12-05 the session host gave up after
//! 30 s: the late answer was dropped with what it decoded, the rest of the output went unread, and
//! every chunk added "Lervo could not read part of the agent's output" (pli_eaaa1a59).

use std::time::Duration;

use lervo_session_core::ports::Decoded;
use lervo_session_core::transcript::{Content, Input};

/// How long reading one chunk of output takes before it counts as slow, and how long the session
/// host waits for its answer at most. Waiting is the retry: the resident process already holds
/// the chunk, so sending it again would decode it twice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OutputPatience {
    pub slow: Duration,
    pub most: Duration,
}

impl Default for OutputPatience {
    fn default() -> Self {
        Self {
            slow: Duration::from_secs(30),
            most: Duration::from_secs(5 * 60),
        }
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
    use super::Stretch;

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
