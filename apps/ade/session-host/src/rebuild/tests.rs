use std::collections::BTreeMap;

use lervo_session_core::transcript::{Content, Input, Item, NoticeValue};
use lervo_session_protocol::ConversationItem;
use lervo_session_protocol::codec::{decode_record, encode};
use lervo_session_store::ConversationStore;

use lervo_session_core::ports::TranscriptMark;

use super::open_synced;
use crate::diagnostics::Diagnostics;
use crate::index::Index;
use crate::index_damage;
use crate::items::to_wire;
use crate::transcript_mark::{self, Resume};
use crate::transcript_read::Read;

/// A whole read of `items`, with no mark.
fn whole(items: Vec<Input>) -> Read {
    Read {
        items,
        from: None,
        mark: None,
    }
}

fn marked(after: &str, settled: u64) -> Option<TranscriptMark> {
    Some(TranscriptMark {
        after: after.to_owned(),
        settled,
    })
}

fn said(text: &str, at: u64) -> Input {
    Input::Item {
        content: Content::UserMessage {
            text: text.to_owned(),
            images: None,
        },
        created_at_ms: at,
    }
}

#[test]
fn replaces_an_index_that_differs_from_the_transcript_and_keeps_one_that_matches() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("ses_1");
    let mut store = ConversationStore::open(&path, 1024).unwrap();
    store.append(b"native only").unwrap();
    drop(store);

    let transcript = vec![
        said("from the terminal", 1),
        said("and the conversation", 2),
    ];
    let store = open_synced(&path, 1024, Some(whole(transcript.clone())))
        .unwrap()
        .store;
    assert_eq!(store.len(), 2);
    drop(store);

    let store = open_synced(&path, 1024, Some(whole(transcript)))
        .unwrap()
        .store;
    assert_eq!(store.len(), 2);
    drop(store);

    let store = open_synced(&path, 1024, Some(whole(Vec::new())))
        .unwrap()
        .store;
    assert_eq!(store.len(), 2);
}

fn notice(code: &str, at: u64) -> Content {
    let mut parameters = BTreeMap::new();
    parameters.insert(
        "names".to_owned(),
        NoticeValue::Text(format!("{code} {at}")),
    );
    Content::LervoNotice {
        code: code.to_owned(),
        parameters,
    }
}

/// Writes `contents` into a new index at `path`, as the live session would have.
fn live_index(path: &std::path::Path, contents: Vec<(Content, u64)>) {
    let mut store = ConversationStore::open(path, 1024).unwrap();
    for (content, created_at_ms) in contents {
        let item = Item {
            position: store.len(),
            created_at_ms,
            content,
            streaming: false,
        };
        store
            .append(&encode(&to_wire(&item).unwrap()).unwrap())
            .unwrap();
    }
}

/// Each item of the index as its kind, its code or text, and whether its identifier names
/// its position.
fn read_back(store: &mut ConversationStore) -> Vec<(String, bool)> {
    let records = store.read(0, store.len()).unwrap();
    records
        .iter()
        .enumerate()
        .map(|(position, record)| {
            let item: ConversationItem = decode_record(record).unwrap();
            let value = serde_json::to_value(&item).unwrap();
            let id = value["itemId"].as_str().unwrap().to_owned();
            let what = match &item {
                ConversationItem::LervoNoticeItem(notice) => notice.code.as_str().to_owned(),
                _ => value["text"].as_str().unwrap_or_default().to_owned(),
            };
            (what, id == format!("i{position:x}"))
        })
        .collect()
}

#[test]
fn keeps_the_lervo_lines_of_an_index_it_rebuilds_at_their_times() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("ses_1");
    live_index(
        &path,
        vec![
            (
                Content::UserMessage {
                    text: "first".to_owned(),
                    images: None,
                },
                1,
            ),
            (Content::AgentMessage("asked @Haru".to_owned()), 2),
            (notice("turn_ended", 3), 3),
            (notice("work_mentions", 4), 4),
        ],
    );

    // A turn from the CLI conversation after the native one, and the transcript's own turn
    // ends; the live index's work line is in no transcript.
    let turn_end = |at| Input::Item {
        content: notice("turn_ended", at),
        created_at_ms: at,
    };
    let transcript = vec![
        said("first", 1),
        Input::Item {
            content: Content::AgentMessage("asked @Haru".to_owned()),
            created_at_ms: 2,
        },
        turn_end(3),
        said("from the terminal", 5),
        turn_end(6),
    ];
    let mut store = open_synced(&path, 1024, Some(whole(transcript.clone())))
        .unwrap()
        .store;
    let kept: Vec<(String, bool)> = [
        "first",
        "asked @Haru",
        "turn_ended",
        "work_mentions",
        "from the terminal",
        "turn_ended",
    ]
    .into_iter()
    .map(|what| (what.to_owned(), true))
    .collect();
    assert_eq!(read_back(&mut store), kept);
    drop(store);

    // Opened again with the same transcript, the index differs only by its Lervo line and
    // stays as it is.
    let mut store = open_synced(&path, 1024, Some(whole(transcript)))
        .unwrap()
        .store;
    assert_eq!(read_back(&mut store), kept);
}

#[test]
fn rebuilds_an_index_with_a_damaged_segment_from_the_transcript() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("ses_1");
    let count = super::ITEMS_PER_SEGMENT + 44;
    live_index(
        &path,
        (0..count)
            .map(|at| (Content::AgentMessage(format!("said {at}")), at))
            .collect(),
    );
    let segment = path.join("0000000000000000.seg");
    let length = std::fs::metadata(&segment).unwrap().len();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&segment)
        .unwrap()
        .set_len(length - 3)
        .unwrap();

    let transcript: Vec<Input> = (0..=count)
        .map(|at| Input::Item {
            content: Content::AgentMessage(format!("said {at}")),
            created_at_ms: at,
        })
        .collect();
    let mut store = open_synced(&path, 1024, Some(whole(transcript)))
        .unwrap()
        .store;
    assert_eq!(store.len(), count + 1);
    assert!(read_back(&mut store).iter().all(|(_, named)| *named));
}

#[test]
fn leaves_an_index_that_differs_from_the_transcript_only_by_lervo_lines() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("ses_1");
    live_index(
        &path,
        vec![
            (
                Content::UserMessage {
                    text: "first".to_owned(),
                    images: None,
                },
                1,
            ),
            (notice("work_mentions", 2), 2),
            (notice("work_next", 3), 3),
        ],
    );
    let modified = std::fs::read_dir(&path)
        .unwrap()
        .map(|entry| entry.unwrap().metadata().unwrap().modified().unwrap())
        .max();

    let mut store = open_synced(&path, 1024, Some(whole(vec![said("first", 1)])))
        .unwrap()
        .store;
    assert_eq!(store.len(), 3);
    assert_eq!(read_back(&mut store)[1].0, "work_mentions");
    let after = std::fs::read_dir(&path)
        .unwrap()
        .map(|entry| entry.unwrap().metadata().unwrap().modified().unwrap())
        .max();
    assert_eq!(after, modified);
}

fn agent(text: &str, at: u64) -> Input {
    Input::Item {
        content: Content::AgentMessage(text.to_owned()),
        created_at_ms: at,
    }
}

#[test]
fn replaces_only_the_items_after_the_mark_and_keeps_the_next_one() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("ses_1");
    let read = Read {
        items: vec![said("a", 1), agent("b", 2), agent("c, being written", 3)],
        from: None,
        mark: marked("m1", 2),
    };
    drop(open_synced(&path, 1024, Some(read)).unwrap().store);
    let resume = |after: &str, kept| {
        Some(Resume {
            after: after.to_owned(),
            kept,
        })
    };
    assert_eq!(transcript_mark::read(&path).unwrap(), resume("m1", 2));

    // The live session adds a Lervo line after the unsettled item.
    let mut store = ConversationStore::open(&path, 1024).unwrap();
    let line = Item {
        position: store.len(),
        created_at_ms: 4,
        content: notice("work_mentions", 4),
        streaming: false,
    };
    store
        .append(&encode(&to_wire(&line).unwrap()).unwrap())
        .unwrap();
    drop(store);

    // The next read starts after the mark and gives the unsettled item again, finished.
    let read = Read {
        items: vec![agent("c", 3), said("d", 5)],
        from: Some(2),
        mark: marked("m2", 1),
    };
    let mut store = open_synced(&path, 1024, Some(read)).unwrap().store;
    let kept: Vec<(String, bool)> = ["a", "b", "c", "work_mentions", "d"]
        .into_iter()
        .map(|what| (what.to_owned(), true))
        .collect();
    assert_eq!(read_back(&mut store), kept);
    drop(store);
    assert_eq!(transcript_mark::read(&path).unwrap(), resume("m2", 3));

    // A read with nothing new keeps the index and the items before the mark.
    let read = Read {
        items: Vec::new(),
        from: Some(3),
        mark: marked("m2", 0),
    };
    let mut store = open_synced(&path, 1024, Some(read)).unwrap().store;
    assert_eq!(read_back(&mut store), kept);
    assert_eq!(transcript_mark::read(&path).unwrap(), resume("m2", 3));
}

#[test]
fn drops_a_mark_the_index_no_longer_holds_and_one_a_read_did_not_give() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("ses_1");
    let read = Read {
        items: vec![said("a", 1)],
        from: None,
        mark: marked("m1", 1),
    };
    drop(open_synced(&path, 1024, Some(read)).unwrap().store);

    // A mark past the index's end cannot place the items after it.
    let read = Read {
        items: vec![agent("b", 2)],
        from: Some(9),
        mark: marked("m2", 1),
    };
    let opened = open_synced(&path, 1024, Some(read)).unwrap();
    assert_eq!(opened.mark_dropped, Some("index_moved"));
    assert_eq!(opened.store.len(), 1);
    drop(opened);
    assert_eq!(transcript_mark::read(&path).unwrap(), None);

    // A whole read that gave no mark leaves none.
    let resume = Resume {
        after: "m1".to_owned(),
        kept: 1,
    };
    transcript_mark::write(&path, &resume).unwrap();
    drop(open_synced(&path, 1024, Some(whole(vec![said("a", 1)]))).unwrap());
    assert_eq!(transcript_mark::read(&path).unwrap(), None);
}

#[tokio::test]
async fn heals_damage_before_the_mark_once_a_range_read_finds_it() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("ses_1");
    let count = super::ITEMS_PER_SEGMENT + 44;
    let transcript: Vec<Input> = (0..count)
        .map(|at| agent(&format!("said {at}"), at))
        .collect();
    let read = Read {
        items: transcript.clone(),
        from: None,
        mark: marked("m1", count),
    };
    drop(open_synced(&path, 1024, Some(read)).unwrap().store);
    let segment = path.join("0000000000000000.seg");
    let length = std::fs::metadata(&segment).unwrap().len();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&segment)
        .unwrap()
        .set_len(length - 3)
        .unwrap();

    // An open after the mark reads none of the segments before it, so it keeps the mark.
    let read = Read {
        items: vec![agent("new", count)],
        from: Some(count),
        mark: marked("m2", 1),
    };
    let opened = open_synced(&path, 1024, Some(read)).unwrap();
    assert_eq!(opened.mark_dropped, None);

    // A range read that reaches the damaged segment drops the mark.
    let found = path.clone();
    let index = Index::spawn(
        opened.store,
        Box::new(move || index_damage::found(&found, "ses_1", &Diagnostics::disabled())),
    )
    .unwrap();
    assert_eq!(index.read(0, 10).await.unwrap(), None);
    drop(index);
    assert_eq!(transcript_mark::read(&path).unwrap(), None);

    // With no mark, the next open reads whole and rebuilds the damaged index.
    let mut whole_read = transcript;
    whole_read.push(agent("new", count));
    let mut store = open_synced(&path, 1024, Some(whole(whole_read)))
        .unwrap()
        .store;
    assert_eq!(store.len(), count + 1);
    assert_eq!(store.read(0, 10).unwrap().len(), 10);
}
