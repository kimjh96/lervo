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
/// `resume` when the index has a mark. It fails with `transcript_unreadable` when the core does
/// not answer a page and `transcript_too_large` past the bounds.
pub(crate) async fn read<C: Core>(
    core: &C,
    workspace: &str,
    session: Option<&str>,
    resume: Option<&Resume>,
) -> Result<Read, &'static str> {
    let mut resume = resume;
    'read: loop {
        let after = resume.map(|resume| resume.after.as_str());
        let mut items = Vec::new();
        let mut bytes = 0;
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
mod tests {
    use std::sync::Mutex;

    use lervo_session_core::ports::{
        CommandOutcome, ConversationMode, Core, Disconnected, Failure, FailureCode, Launch,
        TranscriptMark, TranscriptPage,
    };
    use lervo_session_core::transcript::{Content, Input};
    use serde_json::{Map, Value};

    use super::read;
    use crate::transcript_mark::Resume;

    /// A core whose transcript holds `items`, marked after `settled` of them; a read from any
    /// mark but `known` finds it lost.
    struct Script {
        items: Vec<&'static str>,
        known: &'static str,
        asked: Mutex<Vec<(Option<String>, u64)>>,
    }

    fn said(text: &str) -> Input {
        Input::Item {
            content: Content::AgentMessage(text.to_owned()),
            created_at_ms: 1,
        }
    }

    impl Core for Script {
        type Decoder = Disconnected;

        fn decoder(&self, _launch: &Launch) -> Disconnected {
            Disconnected
        }

        async fn open(
            &self,
            _: &str,
            _: Option<ConversationMode>,
            _: Vec<String>,
        ) -> Result<Launch, Failure> {
            Err(Failure::new(FailureCode::ApplicationUnavailable))
        }

        async fn command(&self, _: &str, _: Map<String, Value>) -> Result<CommandOutcome, Failure> {
            Err(Failure::new(FailureCode::ApplicationUnavailable))
        }

        async fn transcript(
            &self,
            _workspace_id: &str,
            _session_id: Option<&str>,
            after: Option<&str>,
            offset: u64,
            _limit: u64,
        ) -> Result<TranscriptPage, Failure> {
            self.asked
                .lock()
                .unwrap()
                .push((after.map(str::to_owned), offset));
            let start = match after {
                None => 0,
                Some(after) if after == self.known => 2,
                Some(_) => {
                    return Ok(TranscriptPage {
                        after_lost: true,
                        ..TranscriptPage::empty()
                    });
                }
            };
            // One item a page, so a read takes several.
            let at = start + usize::try_from(offset).unwrap();
            let complete = at + 1 >= self.items.len();
            Ok(TranscriptPage {
                items: self
                    .items
                    .get(at)
                    .map(|text| said(text))
                    .into_iter()
                    .collect(),
                complete,
                resume: complete.then(|| TranscriptMark {
                    after: "end".to_owned(),
                    settled: 1,
                }),
                after_lost: false,
            })
        }
    }

    fn script() -> Script {
        Script {
            items: vec!["a", "b", "c", "d"],
            known: "two",
            asked: Mutex::new(Vec::new()),
        }
    }

    #[tokio::test]
    async fn reads_whole_without_a_mark_and_keeps_the_last_page_mark() {
        let core = script();
        let read = read(&core, "wks_1", None, None).await.unwrap();
        assert_eq!(read.items.len(), 4);
        assert_eq!(read.from, None);
        let mark = TranscriptMark {
            after: "end".to_owned(),
            settled: 1,
        };
        assert_eq!(read.mark, Some(mark));
        let asked = core.asked.lock().unwrap().clone();
        assert_eq!(asked, [(None, 0), (None, 1), (None, 2), (None, 3)]);
    }

    #[tokio::test]
    async fn reads_only_what_follows_the_mark_with_offsets_from_it() {
        let core = script();
        let resume = Resume {
            after: "two".to_owned(),
            kept: 5,
        };
        let read = read(&core, "wks_1", None, Some(&resume)).await.unwrap();
        assert_eq!(read.items, [said("c"), said("d")]);
        assert_eq!(read.from, Some(5));
        let asked = core.asked.lock().unwrap().clone();
        let after = Some("two".to_owned());
        assert_eq!(asked, [(after.clone(), 0), (after, 1)]);
    }

    #[tokio::test]
    async fn reads_whole_once_the_core_finds_the_mark_lost() {
        let core = script();
        let resume = Resume {
            after: "gone".to_owned(),
            kept: 5,
        };
        let read = read(&core, "wks_1", None, Some(&resume)).await.unwrap();
        assert_eq!(read.items.len(), 4);
        assert_eq!(read.from, None);
        let asked = core.asked.lock().unwrap().clone();
        assert_eq!(asked[0], (Some("gone".to_owned()), 0));
        assert_eq!(&asked[1..], [(None, 0), (None, 1), (None, 2), (None, 3)]);
    }
}
