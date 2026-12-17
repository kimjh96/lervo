use std::fs::{self, OpenOptions};
use std::path::Path;

use lervo_session_core::paging::ITEMS_PER_SEGMENT;
use lervo_session_core::transcript::{Content, Input, Item};
use lervo_session_protocol::codec::{decode_record, encode};
use lervo_session_store::ConversationStore;
use serde_json::Value;

use super::{Carried, awaited, carried, carry, mark, pending, resolve};
use crate::items::to_wire;
use crate::rebuild::{open_synced, projected};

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
    let mut store =
        open_synced(&directory, 1024, Some(projected(vec![said("after", 10)]))).unwrap();
    assert_eq!(
        texts(&mut store),
        named(&["before the bound", "its answer", "after"])
    );
    drop(store);

    // A join while the session runs names the same earlier session again: nothing moves.
    carry(root.path(), "ses_2", "ses_1").unwrap();
    let transcript = vec![said("after", 10), said("and more", 11)];
    let mut store = open_synced(&directory, 1024, Some(projected(transcript))).unwrap();
    assert_eq!(
        texts(&mut store),
        named(&["before the bound", "its answer", "after", "and more"])
    );
    assert_eq!(carried(&directory).unwrap(), from_first(2));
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

    let mut store =
        open_synced(&directory, 1024, Some(projected(vec![said("after", 10)]))).unwrap();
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

/// What the next start of `session` carries, as a start whose launch names no `continues` would.
fn next_start(root: &Path, session: &str) -> Option<String> {
    let continues = resolve(root, session, None).unwrap()?;
    carry(root, session, &continues).unwrap();
    Some(continues)
}

#[test]
fn a_later_start_that_names_nothing_makes_the_carry_a_failed_start_left() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    index(&earlier, &["before the bound"]);
    let obstacle = earlier.join("carried.ses_2.staged");
    fs::create_dir(&obstacle).unwrap();
    let first = resolve(root.path(), "ses_2", Some("ses_1")).unwrap();
    assert_eq!(first.as_deref(), Some("ses_1"));
    assert!(carry(root.path(), "ses_2", "ses_1").is_err());
    assert_eq!(
        awaited(root.path()).unwrap(),
        ["ses_1", "ses_2.carrying", "ses_2.replaced"]
    );

    fs::remove_dir(&obstacle).unwrap();
    assert_eq!(next_start(root.path(), "ses_2").as_deref(), Some("ses_1"));
    let directory = root.path().join("ses_2");
    assert_eq!(texts_in(&directory), named(&["before the bound"]));
    assert_eq!(next_start(root.path(), "ses_2"), None);
    assert!(awaited(root.path()).unwrap().is_empty());
}

#[test]
fn a_join_that_stopped_before_removing_the_earlier_index_removes_it_on_the_next_start() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    index(&earlier, &["earlier"]);
    resolve(root.path(), "ses_2", Some("ses_1")).unwrap();
    // The joined index took the session's place; the earlier one was not removed yet.
    let directory = root.path().join("ses_2");
    index(&directory, &["earlier", "own"]);
    mark(&directory, &from_first(1).unwrap()).unwrap();

    assert_eq!(next_start(root.path(), "ses_2").as_deref(), Some("ses_1"));
    assert!(!earlier.exists());
    assert_eq!(texts_in(&directory), named(&["earlier", "own"]));
    assert_eq!(next_start(root.path(), "ses_2"), None);
}

#[test]
fn a_swap_that_failed_after_its_first_rename_keeps_the_joined_index() {
    let root = tempfile::tempdir().unwrap();
    resolve(root.path(), "ses_2", Some("ses_1")).unwrap();
    let staging = root.path().join("ses_2.carrying");
    index(&staging, &["earlier", "own"]);
    super::mark_as(&staging, "ses_2".as_ref(), &from_first(1).unwrap()).unwrap();
    index(&root.path().join("ses_2.replaced"), &["own"]);
    // The session started on a fresh index rebuilt from its own transcript.
    let directory = root.path().join("ses_2");
    index(&directory, &["own"]);

    next_start(root.path(), "ses_2");
    assert_eq!(texts_in(&directory), named(&["earlier", "own"]));
    assert_eq!(carried(&directory).unwrap(), from_first(1));
    assert!(awaited(root.path()).unwrap().is_empty());
}

#[test]
fn a_join_keeps_the_items_before_a_damaged_part_of_the_earlier_index() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    let all: Vec<String> = (0..ITEMS_PER_SEGMENT + 2)
        .map(|at| format!("earlier {at}"))
        .collect();
    index(
        &earlier,
        &all.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    let segment = earlier.join("0000000000000000.seg");
    let length = fs::metadata(&segment).unwrap().len();
    let file = OpenOptions::new().write(true).open(&segment).unwrap();
    file.set_len(length / 2).unwrap();
    let directory = root.path().join("ses_2");
    index(&directory, &["own"]);

    carry(root.path(), "ses_2", "ses_1").unwrap();
    let joined = texts_in(&directory);
    let count = carried(&directory).unwrap().unwrap().count;
    assert_eq!(count, joined.len() as u64 - 1);
    let kept = usize::try_from(count).unwrap() - 2;
    assert!(kept > 1 && kept < all.len() - 2);
    assert_eq!(joined[kept - 1].0, format!("earlier {}", kept - 1));
    assert_eq!(joined[kept].0, format!("earlier {ITEMS_PER_SEGMENT}"));
    assert_eq!(joined[joined.len() - 1].0, "own");
}
