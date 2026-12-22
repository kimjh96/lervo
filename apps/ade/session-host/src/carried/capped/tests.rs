use std::fs::{self, File};
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use super::{Dropped, MAX_WAITING_CARRIES, enforce_cap};
use crate::carried::resolve;

/// An index of `bytes` bytes that was never opened, so only its name orders it among others.
fn index(root: &Path, name: &str, bytes: usize) {
    let directory = root.join(name);
    fs::create_dir_all(&directory).unwrap();
    fs::write(directory.join("segment"), vec![7_u8; bytes]).unwrap();
}

#[test]
fn an_index_a_carry_waits_for_goes_last_and_its_carry_goes_with_it() {
    let root = tempfile::tempdir().unwrap();
    index(root.path(), "ses_1", 100);
    index(root.path(), "ses_9", 100);
    resolve(root.path(), "ses_2", Some("ses_1")).unwrap();

    assert!(enforce_cap(root.path(), 100, &[]).unwrap().is_empty());
    assert!(root.path().join("ses_1").is_dir());
    assert!(!root.path().join("ses_9").exists());
    assert_eq!(
        resolve(root.path(), "ses_2", None).unwrap().as_deref(),
        Some("ses_1")
    );

    assert_eq!(
        enforce_cap(root.path(), 0, &[]).unwrap(),
        [("ses_2".to_owned(), Dropped::IndexCap)]
    );
    assert!(!root.path().join("ses_1").exists());
    assert_eq!(resolve(root.path(), "ses_2", None).unwrap(), None);
}

#[test]
fn an_index_in_use_stays_even_when_a_carry_waits_for_it() {
    let root = tempfile::tempdir().unwrap();
    index(root.path(), "ses_1", 100);
    resolve(root.path(), "ses_2", Some("ses_1")).unwrap();

    assert!(enforce_cap(root.path(), 0, &["ses_1"]).unwrap().is_empty());
    assert!(root.path().join("ses_1").is_dir());
    assert_eq!(
        resolve(root.path(), "ses_2", None).unwrap().as_deref(),
        Some("ses_1")
    );
}

#[test]
fn past_the_bound_the_least_recently_recorded_carry_is_dropped() {
    let root = tempfile::tempdir().unwrap();
    for at in 0..=MAX_WAITING_CARRIES {
        resolve(root.path(), &format!("ses_b{at}"), Some("ses_a")).unwrap();
    }
    // The record of a lane whose last session never started again is the oldest.
    File::options()
        .write(true)
        .open(root.path().join("continues.ses_b7"))
        .unwrap()
        .set_modified(UNIX_EPOCH + Duration::from_secs(1))
        .unwrap();

    assert_eq!(
        enforce_cap(root.path(), u64::MAX, &[]).unwrap(),
        [("ses_b7".to_owned(), Dropped::WaitingBound)]
    );
    assert_eq!(resolve(root.path(), "ses_b7", None).unwrap(), None);
    assert!(enforce_cap(root.path(), u64::MAX, &[]).unwrap().is_empty());
}
