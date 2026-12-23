use std::fs;
use std::path::Path;

use lervo_session_core::paging::{ITEMS_PER_SEGMENT, item_id};
use lervo_session_protocol::codec::{decode_record, encode};
use lervo_session_store::packed::{Form, form};
use lervo_session_store::{ConversationStore, StoreError};
use serde_json::{Value, json};

use super::{Outcome, Pass};
use crate::carried::{Carried, mark};

const FULL: u64 = ITEMS_PER_SEGMENT;
/// More than any index here takes, and less.
const ROOMY: u64 = u64::MAX;
const NONE: u64 = 0;

/// Every other item is a tool call, made a millisecond after the one before: one that succeeded
/// with output, then an edit with its diff, then one that failed.
fn item(position: u64, from_ms: u64) -> Value {
    let (item_id, created_at_ms) = (item_id(position), from_ms + position);
    if position.is_multiple_of(2) {
        return json!({ "itemId": item_id, "createdAtMs": created_at_ms, "kind": "agent_message",
            "text": format!("said {position}") });
    }
    let (name, status, format) = match position % 6 {
        1 => ("Bash", "succeeded", "output"),
        3 => ("Edit", "succeeded", "diff"),
        _ => ("Bash", "failed", "output"),
    };
    json!({ "itemId": item_id, "createdAtMs": created_at_ms, "kind": "tool_activity", "tool": {
        "name": name, "status": status, "detail": {
            "subject": { "kind": "command", "text": format!("run {position}") },
            "preview": { "format": format, "lines": [format!("+out {position}"), " end"],
                "omittedLines": 3, "omittedAt": 1 } } } })
}

/// As `item`, with the output of a call that succeeded counted as omitted.
fn without_output(position: u64, from_ms: u64) -> Value {
    let mut item = item(position, from_ms);
    if position % 6 == 1 {
        item["tool"]["detail"]["preview"] =
            json!({ "format": "output", "lines": [], "omittedLines": 5, "omittedAt": 0 });
    }
    item
}

/// An index of `total` items, the first `count` of them carried.
fn index(root: &Path, name: &str, total: u64, count: u64, from_ms: u64) {
    let directory = root.join(name);
    let mut store = ConversationStore::open(&directory, 0).unwrap();
    for position in 0..total {
        store
            .append(&encode(&item(position, from_ms)).unwrap())
            .unwrap();
    }
    let from = "ses_0".to_owned();
    mark(&directory, &Carried { from, count }).unwrap();
}

fn stored(root: &Path, name: &str) -> Vec<Value> {
    let mut store = ConversationStore::open(root.join(name), 0).unwrap();
    let total = store.len();
    let records = store.read(0, total).unwrap();
    records
        .iter()
        .map(|record| decode_record(record).unwrap())
        .collect()
}

fn forms(root: &Path, name: &str, segments: u64) -> Vec<Form> {
    (0..segments)
        .map(|segment| form(&root.join(name), segment).unwrap())
        .collect()
}

fn run(root: &Path, limit: u64) -> Outcome {
    let mut pass = Pass::new(root.to_owned(), limit);
    while pass.step() {}
    pass.outcome()
}

/// The bytes of the index `name`.
fn bytes(root: &Path, name: &str) -> u64 {
    fs::read_dir(root.join(name))
        .unwrap()
        .map(|entry| entry.unwrap().metadata().unwrap().len())
        .sum()
}

#[test]
fn packs_only_full_carried_segments_and_changes_no_item() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    // The third segment holds carried items and the session's own.
    index(root, "ses_1", FULL * 4, FULL * 2 + 5, 0);
    index(root, "ses_2", FULL * 2, 0, 0);
    fs::write(root.join("ses_1/img-1.png"), b"image").unwrap();
    let before = stored(root, "ses_1");

    let outcome = run(root, ROOMY);
    assert_eq!((outcome.packed, outcome.shortened), (2, 0));
    assert!(outcome.failed.is_empty() && outcome.over.is_none());
    use Form::{Packed, Plain};
    assert_eq!(forms(root, "ses_1", 4), [Packed, Packed, Plain, Plain]);
    assert_eq!(forms(root, "ses_2", 2), [Plain, Plain]);
    assert_eq!(stored(root, "ses_1"), before);
    assert_eq!(fs::read(root.join("ses_1/img-1.png")).unwrap(), b"image");
    assert_eq!(run(root, ROOMY).packed, 0);
}

#[test]
fn a_pass_never_packs_the_last_segment() {
    let root = tempfile::tempdir().unwrap();
    index(root.path(), "ses_1", FULL * 2, FULL * 2, 0);
    assert_eq!(run(root.path(), ROOMY).packed, 1);
    assert_eq!(forms(root.path(), "ses_1", 2), [Form::Packed, Form::Plain]);
}

#[test]
fn a_stopped_pass_is_finished_by_the_next() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    index(root, "ses_1", FULL * 3 + 1, FULL * 3, 0);
    let mut stopped = Pass::new(root.to_owned(), ROOMY);
    // The plan, then one segment.
    assert!(stopped.step() && stopped.step());
    drop(stopped);
    // What a rewrite that stopped before its rename leaves.
    fs::write(root.join("ses_1/0000000000000001.seg-staged"), b"half").unwrap();
    assert_eq!(run(root, ROOMY).packed, 2);
    assert_eq!(forms(root, "ses_1", 3), [Form::Packed; 3]);
    assert!(!root.join("ses_1/0000000000000001.seg-staged").exists());
}

#[test]
fn past_the_limit_the_oldest_output_goes_first_and_nothing_else() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    index(root, "ses_new", FULL * 2 + 1, FULL * 2, 1_000_000);
    index(root, "ses_old", FULL * 2 + 1, FULL * 2, 0);
    run(root, ROOMY);
    let held = bytes(root, "ses_new") + bytes(root, "ses_old");

    // One byte too many costs one segment, the oldest of both indexes.
    let outcome = run(root, held - 1);
    assert_eq!((outcome.shortened, outcome.over), (1, None));
    assert_eq!(forms(root, "ses_old", 2), [Form::Shortened, Form::Packed]);
    assert_eq!(forms(root, "ses_new", 2), [Form::Packed; 2]);
    let expected: Vec<Value> = (0..FULL * 2 + 1)
        .map(|position| match position {
            0..FULL => without_output(position, 0),
            _ => item(position, 0),
        })
        .collect();
    assert_eq!(stored(root, "ses_old"), expected);
    assert_eq!(run(root, held - 1).shortened, 0);
}

#[test]
fn a_limit_nothing_left_can_meet_is_told() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    index(root, "ses_1", FULL * 2 + 1, FULL * 2, 0);
    let outcome = run(root, NONE);
    assert_eq!((outcome.packed, outcome.shortened), (2, 2));
    assert_eq!(outcome.over, Some(bytes(root, "ses_1")));
    let items = stored(root, "ses_1");
    assert_eq!(items.len() as u64, FULL * 2 + 1);
    assert_eq!(items.last(), Some(&item(FULL * 2, 0)));
    let outcome = run(root, NONE);
    assert_eq!((outcome.packed, outcome.shortened), (0, 0));
    assert!(outcome.over.is_some());
}

#[test]
fn a_damaged_segment_and_marker_stay_and_are_named_beside_the_rest() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    index(root, "ses_1", FULL * 2 + 1, FULL * 2, 0);
    index(root, "ses_2", FULL + 1, FULL, 0);
    let segment = root.join("ses_1/0000000000000000.seg");
    let mut damaged = fs::read(&segment).unwrap();
    damaged.pop();
    fs::write(&segment, &damaged).unwrap();
    fs::write(root.join("ses_2/carried.ses_2"), b"{").unwrap();

    let outcome = run(root, ROOMY);
    assert_eq!(outcome.packed, 1);
    assert_eq!(fs::read(&segment).unwrap(), damaged);
    assert_eq!(forms(root, "ses_2", 1), [Form::Plain]);
    assert!(outcome.failed.iter().any(
        |(name, error)| name == "ses_1" && matches!(error, StoreError::Corrupt { segment: 0 })
    ));
    assert!(outcome.failed.iter().any(|(name, _)| name == "ses_2"));
    // What lies before a packed segment was met once, and is not read again.
    let again = run(root, ROOMY);
    assert!(again.failed.iter().all(|(name, _)| name == "ses_2"));
}

#[test]
fn an_index_that_cannot_be_written_holds_back_no_other() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    // The oldest, so a pass meets it first in both of its stages.
    index(root, "ses_1", FULL * 2 + 1, FULL * 2, 0);
    index(root, "ses_2", FULL * 2 + 1, FULL * 2, 1_000_000);
    let before = stored(root, "ses_1");
    // A directory in the place of the staged file, so no rewrite of this index can start.
    for segment in 0..2 {
        fs::create_dir(root.join(format!("ses_1/{segment:016}.seg-staged"))).unwrap();
    }

    let outcome = run(root, NONE);
    assert_eq!((outcome.packed, outcome.shortened), (2, 2));
    assert_eq!(forms(root, "ses_1", 2), [Form::Plain; 2]);
    assert_eq!(forms(root, "ses_2", 2), [Form::Shortened; 2]);
    // Once in each stage: its second segment is not tried after its first.
    let failed: Vec<_> = outcome.failed.iter().map(|(name, _)| &**name).collect();
    assert_eq!(failed, ["ses_1", "ses_1"]);
    assert!(outcome.over.is_some());
    assert_eq!(stored(root, "ses_1"), before);
}

#[test]
fn an_index_a_carry_moved_between_two_steps_is_left_alone() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    index(root, "ses_1", FULL * 2 + 1, FULL * 2, 0);
    let mut pass = Pass::new(root.to_owned(), ROOMY);
    assert!(pass.step());
    // The carry names its marker for the session it moves the index to.
    fs::rename(root.join("ses_1"), root.join("ses_2")).unwrap();
    while pass.step() {}
    let outcome = pass.outcome();
    assert_eq!((outcome.packed, outcome.failed.len()), (0, 0));
    assert_eq!(forms(root, "ses_2", 2), [Form::Plain; 2]);
}
