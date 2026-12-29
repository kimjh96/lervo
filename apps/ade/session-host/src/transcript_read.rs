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
/// How many times a read starts again because another run of the core answered in the middle of it.
/// A core is replaced by an upgrade or after it ended, so more than a few in one read is a core that
/// keeps ending.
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
/// `resume` when the index has a mark. A page that another run of the core answered than the pages
/// before it starts the read again: its offset counted the items the earlier run gave, and the new
/// run can count them differently, such as one that also gives the notice of a held answer. It fails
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
            if *read_from.get_or_insert(page.answered_by) != page.answered_by {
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
        /// How many pages each run of the core answers before the next one does; the last run
        /// answers every page after them.
        runs: Vec<usize>,
        /// What the runs after the first give instead of `items`.
        later: Vec<&'static str>,
    }

    impl Script {
        /// The run that answers the page asked for as number `asked`, counted from 1.
        fn run(&self, asked: usize) -> usize {
            let mut before = 0;
            for (run, pages) in self.runs.iter().enumerate() {
                before += pages;
                if asked <= before {
                    return run;
                }
            }
            self.runs.len()
        }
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
            let run = {
                let mut asked = self.asked.lock().unwrap();
                asked.push((after.map(str::to_owned), offset));
                self.run(asked.len())
            };
            let items = if run == 0 { &self.items } else { &self.later };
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
            let complete = at + 1 >= items.len();
            Ok(TranscriptPage {
                items: items.get(at).map(|text| said(text)).into_iter().collect(),
                complete,
                resume: complete.then(|| TranscriptMark {
                    after: "end".to_owned(),
                    settled: 1,
                }),
                after_lost: false,
                answered_by: Some(run as u64),
            })
        }
    }

    fn script() -> Script {
        Script {
            items: vec!["a", "b", "c", "d"],
            known: "two",
            asked: Mutex::new(Vec::new()),
            runs: vec![usize::MAX],
            later: Vec::new(),
        }
    }

    /// A core whose runs answer `runs` pages each, and whose runs after the first also give the
    /// notice of a held answer, `b held`, so every item after it stands one place later.
    fn replaced(runs: Vec<usize>) -> Script {
        Script {
            runs,
            later: vec!["a", "b", "b held", "c", "d"],
            ..script()
        }
    }

    #[tokio::test]
    async fn reads_again_from_the_start_when_another_run_of_the_core_answers() {
        let core = replaced(vec![3]);
        let read = read(&core, "wks_1", None, None).await.unwrap();
        // Read on at offset 3, the new run gave `c` a second time.
        assert_eq!(read.items, ["a", "b", "b held", "c", "d"].map(said));
        let asked = core.asked.lock().unwrap().clone();
        assert_eq!(asked[..4], [(None, 0), (None, 1), (None, 2), (None, 3)]);
        assert_eq!(asked[4], (None, 0));
    }

    #[tokio::test]
    async fn starts_after_the_mark_again_when_another_run_of_the_core_answers() {
        let core = replaced(vec![1]);
        let resume = Resume {
            after: "two".to_owned(),
            kept: 5,
        };
        let read = read(&core, "wks_1", None, Some(&resume)).await.unwrap();
        assert_eq!(read.items, ["b held", "c", "d"].map(said));
        assert_eq!(read.from, Some(5));
    }

    #[tokio::test]
    async fn stops_reading_from_a_core_that_keeps_being_replaced() {
        let core = replaced(vec![2; 40]);
        let failed = read(&core, "wks_1", None, None).await.unwrap_err();
        assert_eq!(failed, "transcript_core_changed");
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
