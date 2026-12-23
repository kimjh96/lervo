// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]

use std::fs;
use std::path::Path;

use lervo_session_core::paging::ITEMS_PER_SEGMENT;
use lervo_session_store::packed::{Form, form, pack, shorten};
use lervo_session_store::{ConversationStore, StoreError};

const FULL: u64 = ITEMS_PER_SEGMENT;

fn item(position: u64) -> Vec<u8> {
    format!("item {position} {}", "output ".repeat(20)).into_bytes()
}

fn items(range: std::ops::Range<u64>) -> Vec<Vec<u8>> {
    range.map(item).collect()
}

fn filled(directory: &Path, count: u64) {
    let mut store = ConversationStore::open(directory, 0).unwrap();
    for position in 0..count {
        store.append(&item(position)).unwrap();
    }
}

fn open(directory: &Path) -> ConversationStore {
    ConversationStore::open(directory, 0).unwrap()
}

#[test]
fn a_packed_segment_takes_less_and_reads_back_the_same() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path();
    filled(path, FULL * 2 + 3);
    let segment = path.join("0000000000000000.seg");
    let before = fs::metadata(&segment).unwrap().len();
    let freed = pack(path, 0).unwrap();
    assert_eq!(before - freed, fs::metadata(&segment).unwrap().len());
    assert!(freed > before / 2, "{freed} of {before}");
    assert_eq!(form(path, 0).unwrap(), Form::Packed);
    assert_eq!(form(path, 1).unwrap(), Form::Plain);

    let mut store = open(path);
    assert_eq!(store.len(), FULL * 2 + 3);
    assert_eq!(store.read(0, FULL * 2 + 3).unwrap(), items(0..FULL * 2 + 3));
    assert_eq!(store.append(b"next").unwrap(), FULL * 2 + 3);
}

#[test]
fn a_shortened_segment_changes_only_the_records_answered_for() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path();
    filled(path, FULL + 1);
    pack(path, 0).unwrap();
    shorten(path, 0, |record| {
        (record == item(7)).then(|| b"short".to_vec())
    })
    .unwrap();
    assert_eq!(form(path, 0).unwrap(), Form::Shortened);
    let mut expected = items(0..FULL + 1);
    expected[7] = b"short".to_vec();
    assert_eq!(open(path).read(0, FULL + 1).unwrap(), expected);
}

#[test]
fn a_cut_into_a_packed_segment_goes_on_from_there() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path();
    filled(path, FULL + 1);
    pack(path, 0).unwrap();
    let mut store = open(path);
    store.truncate(10).unwrap();
    assert_eq!(store.append(b"next").unwrap(), 10);
    drop(store);
    let mut expected = items(0..10);
    expected.push(b"next".to_vec());
    let mut store = open(path);
    assert_eq!(store.len(), 11);
    assert_eq!(store.read(0, 11).unwrap(), expected);
}

#[test]
fn a_packed_last_segment_counts_as_full_and_stays() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path();
    filled(path, FULL + 1);
    pack(path, 0).unwrap();
    open(path).truncate(FULL).unwrap();
    let read_only = ConversationStore::open_read_only(path, 0).unwrap();
    assert_eq!(read_only.unwrap().len(), FULL);
    let mut store = open(path);
    assert_eq!(store.len(), FULL);
    assert_eq!(store.append(b"next").unwrap(), FULL);
    assert_eq!(store.read(0, FULL).unwrap(), items(0..FULL));
}

#[test]
fn a_damaged_packed_segment_is_corrupt_and_is_not_rewritten() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path();
    filled(path, FULL + 1);
    pack(path, 0).unwrap();
    let segment = path.join("0000000000000000.seg");
    let mut bytes = fs::read(&segment).unwrap();
    // The last bytes are the checksum, so every record still reads and only it tells.
    *bytes.last_mut().unwrap() ^= 1;
    fs::write(&segment, &bytes).unwrap();

    let mut store = open(path);
    let corrupt = |result| matches!(result, Err(StoreError::Corrupt { segment: 0 }));
    assert!(corrupt(store.read(0, 1).map(drop)));
    assert!(corrupt(store.truncate(5)));
    assert!(corrupt(pack(path, 0).map(drop)));
    // A rewrite would give it a good checksum, and hide the damage.
    assert!(corrupt(shorten(path, 0, |_| None).map(drop)));
    assert_eq!(fs::read(&segment).unwrap(), bytes);
    // What came before the damage can still be kept.
    let kept = store.intact(0).unwrap();
    assert!(kept.len() as u64 > FULL / 2, "{} kept", kept.len());
    assert_eq!(kept, items(0..kept.len() as u64));
}

#[test]
fn a_segment_that_is_not_full_is_not_packed() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path();
    filled(path, 3);
    assert!(matches!(
        pack(path, 0),
        Err(StoreError::Corrupt { segment: 0 })
    ));
    assert_eq!(open(path).read(0, 3).unwrap(), items(0..3));
}
