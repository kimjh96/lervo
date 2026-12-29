//! Reading a session's provider transcript for its native index, page by page: whole, or after
//! the core's mark of the index's last read, so an open costs what the transcript gained since
//! (ADR-0824). A mark the core finds lost turns the read into a whole one.

use lervo_session_core::ports::{Core, TranscriptMark};
use lervo_session_core::transcript::{Content, Input};

use crate::transcript_mark::Resume;

/// Transcript items in one `transcript.read` page.
const TRANSCRIPT_PAGE: u64 = 500;
/// A read larger than this is not taken, and the index stays as it is.
const MAX_TRANSCRIPT_ITEMS: usize = 100_000;
const MAX_TRANSCRIPT_TEXT_BYTES: usize = 64 * 1024 * 1024;
/// How many times a read starts again because a page in the middle of it had another answerer.
/// A core is replaced by an upgrade or after it ended, and one run is asked for more only once its
/// first list succeeded, so more than a few in one read is a core that keeps ending.
const MAX_CORE_CHANGES: usize = 3;

/// What a read gave.
#[derive(Debug)]
pub(crate) struct Read {
    /// The items, oldest first: the whole transcript, or what follows the mark it started after.
    pub(crate) items: Vec<Input>,
    /// When the read started after the index's mark, how many leading items of the index hold
    /// everything before it; the items follow those.
    pub(crate) from: Option<u64>,
    /// The mark the read ended with, for the next read to start after.
    pub(crate) mark: Option<TranscriptMark>,
}

/// Reads the transcript of the workspace's session, or of `session`, one it ran before, after
/// `resume` when the index has a mark. A page of another answerer than the pages before it, another
/// run of the core or one asked for more, starts the read again: its offset counted the items the
/// earlier answerer gave, and the new one can count them differently, such as one that also gives
/// the notice of a held answer. It fails
/// with `transcript_unreadable` when the core does not answer a page, `transcript_core_changed` when
/// the core kept being replaced, and `transcript_too_large` past the bounds.
pub(crate) async fn read<C: Core>(
    core: &C,
    workspace: &str,
    session: Option<&str>,
    resume: Option<&Resume>,
) -> Result<Read, &'static str> {
    let mut resume = resume;
    let mut core_changes = 0;
    'read: loop {
        let after = resume.map(|resume| resume.after.as_str());
        let mut items = Vec::new();
        let mut bytes = 0;
        let mut read_from = None;
        loop {
            let page = core
                .transcript(
                    workspace,
                    session,
                    after,
                    items.len() as u64,
                    TRANSCRIPT_PAGE,
                )
                .await
                .map_err(|_| "transcript_unreadable")?;
            if page.after_lost {
                // Only a read after a mark can lose it; the transcript is then read whole.
                if resume.take().is_some() {
                    continue 'read;
                }
                return Err("transcript_unreadable");
            }
            if *read_from.get_or_insert_with(|| page.answered_by.clone()) != page.answered_by {
                core_changes += 1;
                if core_changes > MAX_CORE_CHANGES {
                    return Err("transcript_core_changed");
                }
                continue 'read;
            }
            let ended = page.complete || page.items.is_empty();
            for item in page.items {
                bytes += text_bytes(&item);
                items.push(item);
            }
            if items.len() > MAX_TRANSCRIPT_ITEMS || bytes > MAX_TRANSCRIPT_TEXT_BYTES {
                return Err("transcript_too_large");
            }
            if ended {
                return Ok(Read {
                    items,
                    from: resume.map(|resume| resume.kept),
                    mark: page.resume,
                });
            }
        }
    }
}

fn text_bytes(input: &Input) -> usize {
    match input {
        Input::Item {
            content:
                Content::UserMessage { text, .. }
                | Content::AgentMessage(text)
                | Content::Question { text, .. },
            ..
        } => text.len(),
        _ => 0,
    }
}

#[cfg(test)]
#[path = "../tests/unit/transcript_read.rs"]
mod tests;
