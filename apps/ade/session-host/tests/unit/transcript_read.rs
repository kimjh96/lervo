use std::sync::Mutex;

use lervo_session_core::ports::{
    CommandOutcome, ConversationMode, Core, Disconnected, Failure, FailureCode, Launch,
    PageAnswerer, TranscriptMark, TranscriptPage,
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
    /// Whether what answers later is the same run, asked for the notices of held answers.
    asked_for_more: bool,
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
            answered_by: Some(if self.asked_for_more {
                PageAnswerer {
                    run: 0,
                    asked: vec!["heldAnswers"; run.min(1)],
                }
            } else {
                PageAnswerer {
                    run: run as u64,
                    asked: Vec::new(),
                }
            }),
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
        asked_for_more: false,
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
async fn reads_again_from_the_start_when_the_same_run_is_asked_for_more() {
    let core = Script {
        asked_for_more: true,
        ..replaced(vec![3])
    };
    let read = read(&core, "wks_1", None, None).await.unwrap();
    assert_eq!(read.items, ["a", "b", "b held", "c", "d"].map(said));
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
