//! The index cap on disk.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]

use std::time::Duration;

use lervo_session_store::ConversationStore;
use lervo_session_store::retention::{enforce, touch};

#[test]
fn removes_the_least_recently_opened_index_beyond_the_cap() {
    let root = tempfile::tempdir().unwrap();
    for name in ["ses_old", "ses_new"] {
        let directory = root.path().join(name);
        touch(&directory).unwrap();
        let mut store = ConversationStore::open(&directory, 0).unwrap();
        store.append(&[7_u8; 1000]).unwrap();
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(
        enforce(root.path(), 1500, &["ses_new"], |_| Ok(false))
            .unwrap()
            .removed,
        ["ses_old"]
    );
    assert!(!root.path().join("ses_old").exists());
    assert!(root.path().join("ses_new").exists());
    assert!(
        enforce(root.path(), 1500, &["ses_new"], |_| Ok(false))
            .unwrap()
            .removed
            .is_empty()
    );
}

#[test]
fn an_only_copy_stays_and_takes_nothing_from_the_cap() {
    let root = tempfile::tempdir().unwrap();
    for name in ["ses_only", "ses_rebuilt"] {
        let directory = root.path().join(name);
        touch(&directory).unwrap();
        let mut store = ConversationStore::open(&directory, 0).unwrap();
        store.append(&[7_u8; 1000]).unwrap();
        std::thread::sleep(Duration::from_millis(20));
    }
    let only = |directory: &std::path::Path| Ok(directory.ends_with("ses_only"));

    assert!(
        enforce(root.path(), 1500, &[], only)
            .unwrap()
            .removed
            .is_empty()
    );
    assert_eq!(
        enforce(root.path(), 0, &[], only).unwrap().removed,
        ["ses_rebuilt"]
    );
    assert!(root.path().join("ses_only").is_dir());
}

#[cfg(unix)]
#[test]
fn an_index_that_cannot_be_removed_hides_no_other_removal() {
    use std::fs::{Permissions, set_permissions, write};
    use std::os::unix::fs::PermissionsExt;

    let root = tempfile::tempdir().unwrap();
    for name in ["ses_a", "ses_b", "ses_c"] {
        std::fs::create_dir(root.path().join(name)).unwrap();
        write(root.path().join(name).join("segment"), [7_u8; 10]).unwrap();
    }
    let locked = root.path().join("ses_b");
    set_permissions(&locked, Permissions::from_mode(0o500)).unwrap();
    let enforced = enforce(root.path(), 0, &[], |_| Ok(false)).unwrap();
    set_permissions(&locked, Permissions::from_mode(0o700)).unwrap();

    assert_eq!(enforced.removed, ["ses_a", "ses_c"]);
    let failed: Vec<&str> = enforced
        .failed
        .iter()
        .map(|(name, _)| name.as_str())
        .collect();
    assert_eq!(failed, ["ses_b"]);
}
