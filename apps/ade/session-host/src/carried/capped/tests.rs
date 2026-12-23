use std::fs::{self, File};
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use super::{MAX_WAITING_CARRIES, enforce_cap};
use crate::carried::{Carried, forget, mark, resolve};

/// An index of `bytes` bytes that was never opened, so only its name orders it among others.
fn index(root: &Path, name: &str, bytes: usize) {
    let directory = root.join(name);
    fs::create_dir_all(&directory).unwrap();
    fs::write(directory.join("segment"), vec![7_u8; bytes]).unwrap();
}

/// The indexes and the carries `enforce_cap` removed under `root` with room for `cap` bytes.
fn capped(root: &Path, cap: u64, keep: &[&str]) -> (Vec<String>, Vec<String>) {
    let capped = enforce_cap(root, cap, keep).unwrap();
    assert!(capped.indexes.failed.is_empty());
    (capped.indexes.removed, capped.carries)
}

/// Dates the record of `session` before every other.
fn oldest(root: &Path, session: &str) {
    File::options()
        .write(true)
        .open(root.join(format!("continues.{session}")))
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1))
        .unwrap();
}

/// What `enforce_cap` removed under `root` with room for nothing, in name order.
fn removed(root: &Path) -> Vec<String> {
    let mut indexes = enforce_cap(root, 0, &[]).unwrap().indexes.removed;
    indexes.sort();
    indexes
}

#[test]
fn an_index_with_carried_items_stays_however_long_ago_it_opened() {
    let root = tempfile::tempdir().unwrap();
    index(root.path(), "ses_1", 100);
    index(root.path(), "ses_8", 100);
    index(root.path(), "ses_9", 100);
    let from = Carried {
        from: "ses_0".to_owned(),
        count: 1,
    };
    mark(&root.path().join("ses_1"), &from).unwrap();

    // The carried index takes nothing from the cap, so both others still fit.
    assert_eq!(capped(root.path(), 200, &[]), (vec![], vec![]));
    assert_eq!(removed(root.path()), ["ses_8", "ses_9"]);
    assert!(root.path().join("ses_1/segment").is_file());
}

#[test]
fn what_a_stopped_carry_left_and_a_damaged_marker_keep_their_index() {
    let root = tempfile::tempdir().unwrap();
    index(root.path(), "ses_1.replaced", 100);
    index(root.path(), "ses_2", 100);
    index(root.path(), "ses_3", 100);
    fs::write(root.path().join("ses_1.replaced/carried.ses_1"), "{}").unwrap();
    fs::write(root.path().join("ses_2/carried.ses_2"), [0xff]).unwrap();
    fs::write(root.path().join("ses_3/carriedelse"), "").unwrap();

    assert_eq!(removed(root.path()), ["ses_3"]);
}

#[test]
fn an_index_a_carry_waits_for_stays_until_the_carry_is_forgotten() {
    let root = tempfile::tempdir().unwrap();
    index(root.path(), "ses_1", 100);
    index(root.path(), "ses_9", 100);
    resolve(root.path(), "ses_2", Some("ses_1")).unwrap();

    assert_eq!(removed(root.path()), ["ses_9"]);
    assert_eq!(
        resolve(root.path(), "ses_2", None).unwrap().as_deref(),
        Some("ses_1")
    );

    forget(root.path(), "ses_2").unwrap();
    assert_eq!(removed(root.path()), ["ses_1"]);
}

#[test]
fn an_index_in_use_stays() {
    let root = tempfile::tempdir().unwrap();
    index(root.path(), "ses_1", 100);

    assert_eq!(capped(root.path(), 0, &["ses_1"]), (vec![], vec![]));
    assert!(root.path().join("ses_1").is_dir());
}

#[test]
fn past_the_bound_the_least_recently_recorded_carry_without_an_index_is_dropped() {
    let root = tempfile::tempdir().unwrap();
    for at in 0..=MAX_WAITING_CARRIES {
        resolve(root.path(), &format!("ses_b{at}"), Some("ses_a")).unwrap();
    }
    oldest(root.path(), "ses_b7");

    assert_eq!(
        capped(root.path(), u64::MAX, &[]),
        (vec![], vec!["ses_b7".to_owned()])
    );
    assert_eq!(resolve(root.path(), "ses_b7", None).unwrap(), None);
    assert_eq!(capped(root.path(), u64::MAX, &[]), (vec![], vec![]));
}

/// The core may have removed the transcript already, so the index may be the only copy however
/// many carries were recorded since.
#[test]
fn past_the_bound_a_carry_whose_index_is_there_keeps_its_record_and_its_index() {
    let root = tempfile::tempdir().unwrap();
    index(root.path(), "ses_only", 100);
    index(root.path(), "ses_9", 100);
    resolve(root.path(), "ses_later", Some("ses_only")).unwrap();
    oldest(root.path(), "ses_later");
    for at in 0..=MAX_WAITING_CARRIES {
        resolve(root.path(), &format!("ses_b{at}"), Some("ses_a")).unwrap();
    }

    let (indexes, carries) = capped(root.path(), 0, &[]);
    assert_eq!(indexes, ["ses_9"]);
    assert_eq!(carries.len(), 1);
    assert!(root.path().join("ses_only/segment").is_file());
    assert_eq!(
        resolve(root.path(), "ses_later", None).unwrap().as_deref(),
        Some("ses_only")
    );
}

/// A carry that stopped halfway leaves its items beside the index it was making.
#[test]
fn what_a_stopped_carry_left_is_kept_with_the_record_that_waits_for_it() {
    for left in ["ses_later.carrying", "ses_later.replaced"] {
        let root = tempfile::tempdir().unwrap();
        index(root.path(), left, 100);
        index(root.path(), "ses_9", 100);
        resolve(root.path(), "ses_later", Some("ses_only")).unwrap();
        oldest(root.path(), "ses_later");
        for at in 0..=MAX_WAITING_CARRIES {
            resolve(root.path(), &format!("ses_b{at}"), Some("ses_a")).unwrap();
        }

        let (indexes, carries) = capped(root.path(), 0, &[]);
        assert_eq!(indexes, ["ses_9"], "{left}");
        assert_eq!(carries.len(), 1, "{left}");
        assert!(root.path().join(left).join("segment").is_file());
        assert_eq!(
            resolve(root.path(), "ses_later", None).unwrap().as_deref(),
            Some("ses_only"),
            "{left}"
        );
    }
}
