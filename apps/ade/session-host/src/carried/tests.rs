use std::fs::{self, OpenOptions};
use std::path::Path;

use lervo_session_core::paging::ITEMS_PER_SEGMENT;
use lervo_session_core::transcript::{Content, Input, Item};
use lervo_session_protocol::codec::{decode_record, encode};
use lervo_session_store::ConversationStore;
use serde_json::Value;

use super::awaiting::waiting;
use super::{Carried, carried, carry, chain, forget, mark, pending, resolve};
use crate::items::to_wire;
use crate::rebuild::open_synced;
use crate::transcript_read::Read;

#[path = "../../tests/unit/carried/joined_images.rs"]
mod joined_images;

/// A whole read of `items`, with no mark.
fn whole(items: Vec<Input>) -> Read {
    Read {
        items,
        from: None,
        mark: None,
    }
}

/// The indexes the carries that wait still need, the most recently recorded carry first.
fn awaited(root: &Path) -> std::io::Result<Vec<String>> {
    Ok(waiting(root)?
        .into_iter()
        .flat_map(|carry| carry.indexes)
        .collect())
}

fn message(text: &str) -> Content {
    Content::AgentMessage(text.to_owned())
}

fn said(text: &str, created_at_ms: u64) -> Input {
    Input::Item {
        content: message(text),
        created_at_ms,
    }
}

/// Writes an index at `path` of one agent message per text, as a live session would have.
fn index(path: &Path, texts: &[&str]) {
    let mut store = ConversationStore::open(path, 0).unwrap();
    for (at, text) in (0..).zip(texts) {
        let item = Item {
            position: store.len(),
            created_at_ms: at,
            content: message(text),
            streaming: false,
        };
        store
            .append(&encode(&to_wire(&item).unwrap()).unwrap())
            .unwrap();
    }
}

/// Each item's text, and whether its identifier names its position.
fn texts(store: &mut ConversationStore) -> Vec<(String, bool)> {
    let records = store.read(0, store.len()).unwrap();
    records
        .iter()
        .enumerate()
        .map(|(position, record)| {
            let item: Value = decode_record(record).unwrap();
            let text = item["text"].as_str().unwrap_or_default().to_owned();
            (text, item["itemId"] == format!("i{position:x}"))
        })
        .collect()
}

fn texts_in(path: &Path) -> Vec<(String, bool)> {
    texts(&mut ConversationStore::open(path, 0).unwrap())
}

fn named(all: &[&str]) -> Vec<(String, bool)> {
    all.iter().map(|text| ((*text).to_owned(), true)).collect()
}

fn from_first(count: u64) -> Option<Carried> {
    Some(Carried {
        from: "ses_1".to_owned(),
        count,
    })
}

#[test]
fn carries_the_earlier_index_once_and_a_rebuild_keeps_it() {
    let root = tempfile::tempdir().unwrap();
    index(
        &root.path().join("ses_1"),
        &["before the bound", "its answer"],
    );
    carry(root.path(), "ses_2", "ses_1").unwrap();
    assert!(!root.path().join("ses_1").exists());
    let directory = root.path().join("ses_2");
    assert_eq!(carried(&directory).unwrap(), from_first(2));

    // The new session's transcript holds only its own turns, and the rebuild keeps the rest.
    let mut store = open_synced(&directory, 1024, Some(whole(vec![said("after", 10)])))
        .unwrap()
        .store;
    assert_eq!(
        texts(&mut store),
        named(&["before the bound", "its answer", "after"])
    );
    drop(store);

    // A join while the session runs names the same earlier session again: nothing moves.
    carry(root.path(), "ses_2", "ses_1").unwrap();
    let transcript = vec![said("after", 10), said("and more", 11)];
    let mut store = open_synced(&directory, 1024, Some(whole(transcript)))
        .unwrap()
        .store;
    assert_eq!(
        texts(&mut store),
        named(&["before the bound", "its answer", "after", "and more"])
    );
    assert_eq!(carried(&directory).unwrap(), from_first(2));
}

#[test]
fn a_carried_index_keeps_no_transcript_mark_of_the_earlier_session() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    index(&earlier, &["before the bound"]);
    let resume = crate::transcript_mark::Resume {
        after: "mark of ses_1".to_owned(),
        kept: 1,
    };
    crate::transcript_mark::write(&earlier, &resume).unwrap();
    carry(root.path(), "ses_2", "ses_1").unwrap();
    let directory = root.path().join("ses_2");
    assert!(!directory.join("resume.ses_1").exists());
    assert_eq!(crate::transcript_mark::read(&directory).unwrap(), None);
}

#[test]
fn puts_the_earlier_index_before_the_items_the_session_already_holds() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    index(&earlier, &["earlier"]);
    let image = format!("{}held.png", crate::images::PREFIX);
    fs::write(earlier.join(&image), b"png").unwrap();
    let directory = root.path().join("ses_2");
    index(&directory, &["already here"]);

    carry(root.path(), "ses_2", "ses_1").unwrap();
    assert!(!earlier.exists());
    assert!(!root.path().join("ses_2.carrying").exists());
    assert!(!root.path().join("ses_2.replaced").exists());
    assert!(directory.join(&image).exists());
    assert_eq!(carried(&directory).unwrap(), from_first(1));
    assert_eq!(texts_in(&directory), named(&["earlier", "already here"]));
}

#[test]
fn carries_nothing_without_an_earlier_index() {
    let root = tempfile::tempdir().unwrap();
    index(&root.path().join("ses_2"), &["own"]);
    carry(root.path(), "ses_2", "ses_1").unwrap();
    carry(root.path(), "ses_2", "ses_2").unwrap();
    assert_eq!(carried(&root.path().join("ses_2")).unwrap(), None);
    assert!(pending(root.path(), "ses_2", "ses_1").unwrap());
}

#[test]
fn a_carry_that_fails_before_its_rename_moves_nothing_and_the_next_one_carries() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    index(&earlier, &["before the bound"]);
    // A directory where the marker is staged makes writing it fail.
    let obstacle = earlier.join("carried.ses_2.staged");
    fs::create_dir(&obstacle).unwrap();

    assert!(carry(root.path(), "ses_2", "ses_1").is_err());
    let directory = root.path().join("ses_2");
    assert_eq!(texts_in(&earlier), named(&["before the bound"]));
    assert!(!directory.exists());

    fs::remove_dir(&obstacle).unwrap();
    carry(root.path(), "ses_2", "ses_1").unwrap();
    assert_eq!(carried(&directory).unwrap(), from_first(1));
    assert_eq!(texts_in(&directory), named(&["before the bound"]));
}

#[test]
fn a_join_that_stopped_between_its_renames_is_finished_or_undone() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("ses_2");
    let staging = root.path().join("ses_2.carrying");
    let replaced = root.path().join("ses_2.replaced");

    // Whole under its staging name, with the session's own index moved aside: it is finished.
    index(&staging, &["earlier", "own"]);
    super::mark_as(&staging, "ses_2".as_ref(), &from_first(1).unwrap()).unwrap();
    index(&replaced, &["own"]);
    assert!(!pending(root.path(), "ses_2", "ses_1").unwrap());
    assert_eq!(texts_in(&directory), named(&["earlier", "own"]));
    assert!(!staging.exists() && !replaced.exists());

    // Not yet whole: the session's own index comes back, and the earlier one is carried again.
    fs::remove_dir_all(&directory).unwrap();
    index(&staging, &["earlier"]);
    index(&replaced, &["own"]);
    index(&root.path().join("ses_1"), &["earlier"]);
    carry(root.path(), "ses_2", "ses_1").unwrap();
    assert_eq!(texts_in(&directory), named(&["earlier", "own"]));
    assert_eq!(carried(&directory).unwrap(), from_first(1));
    assert!(!staging.exists() && !replaced.exists());
}

#[test]
fn an_earlier_index_that_appears_again_is_not_carried_twice() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    index(&earlier, &["earlier"]);
    let directory = root.path().join("ses_2");
    index(&directory, &["own"]);
    carry(root.path(), "ses_2", "ses_1").unwrap();

    index(&earlier, &["earlier, written again"]);
    carry(root.path(), "ses_2", "ses_1").unwrap();
    assert_eq!(texts_in(&directory), named(&["earlier", "own"]));
    assert!(!earlier.exists());
}

#[test]
fn a_rebuild_keeps_the_carried_items_before_a_damaged_part() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("ses_2");
    let all: Vec<String> = (0..ITEMS_PER_SEGMENT + 4)
        .map(|at| format!("carried {at}"))
        .collect();
    index(
        &directory,
        &all.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    let recorded = ITEMS_PER_SEGMENT - 1;
    mark(&directory, &from_first(recorded).unwrap()).unwrap();
    // The sealed first segment, which holds the cut, loses its second half.
    let segment = directory.join("0000000000000000.seg");
    let length = fs::metadata(&segment).unwrap().len();
    let file = OpenOptions::new().write(true).open(&segment).unwrap();
    file.set_len(length / 2).unwrap();

    let mut store = open_synced(&directory, 1024, Some(whole(vec![said("after", 10)])))
        .unwrap()
        .store;
    let kept = carried(&directory).unwrap().unwrap().count;
    assert!(kept > 1 && kept < recorded);
    assert_eq!(store.len(), kept + 1);
    let last = store.read(kept - 1, kept + 1).unwrap();
    let texts: Vec<Value> = last
        .iter()
        .map(|record| decode_record(record).unwrap())
        .collect();
    assert_eq!(texts[0]["text"], format!("carried {}", kept - 1));
    assert_eq!(texts[1]["text"], "after");
}

#[test]
fn a_carry_that_stopped_after_its_marker_carries_on_the_next_start() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    index(&earlier, &["before the bound"]);
    // Stopped after the marker went into the earlier index, before the rename that moves both.
    super::mark_as(&earlier, "ses_2".as_ref(), &from_first(1).unwrap()).unwrap();
    assert_eq!(carried(&earlier).unwrap(), None);
    assert!(pending(root.path(), "ses_2", "ses_1").unwrap());

    carry(root.path(), "ses_2", "ses_1").unwrap();
    let directory = root.path().join("ses_2");
    assert_eq!(carried(&directory).unwrap(), from_first(1));
    assert_eq!(texts_in(&directory), named(&["before the bound"]));
}

#[test]
fn a_join_that_stopped_before_its_marker_is_built_again() {
    let root = tempfile::tempdir().unwrap();
    index(&root.path().join("ses_1"), &["earlier"]);
    let directory = root.path().join("ses_2");
    index(&directory, &["own"]);
    // Stopped while the staging index was being built: it has part of the items and no marker.
    let staging = root.path().join("ses_2.carrying");
    index(&staging, &["earlier"]);

    carry(root.path(), "ses_2", "ses_1").unwrap();
    assert_eq!(texts_in(&directory), named(&["earlier", "own"]));
    assert_eq!(carried(&directory).unwrap(), from_first(1));
    assert!(!staging.exists());
}

#[test]
fn a_join_counts_only_the_earlier_items_it_appended() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    index(&earlier, &["first"]);
    ConversationStore::open(&earlier, 0)
        .unwrap()
        .append(b"not an item")
        .unwrap();
    index(&earlier, &["second"]);
    let directory = root.path().join("ses_2");
    index(&directory, &["own"]);

    carry(root.path(), "ses_2", "ses_1").unwrap();
    assert_eq!(texts_in(&directory), named(&["first", "second", "own"]));
    assert_eq!(carried(&directory).unwrap(), from_first(2));
}

mod later_starts;
