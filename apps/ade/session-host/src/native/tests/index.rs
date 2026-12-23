//! What a session's start does to the conversation indexes, and what it records of it.

use lervo_session_core::retention::INDEX_CAP_BYTES;
use lervo_session_protocol::Identifier;

use super::{Lines, provider, until};
use crate::diagnostics::Diagnostics;
use crate::native::{IndexPlace, prepare};

/// A start past the cap records each index it removed, and keeps the one with carried items.
#[tokio::test]
async fn a_start_records_the_index_the_cap_removed_and_keeps_carried_items() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("indexes");
    for name in ["ses_carried", "ses_old"] {
        std::fs::create_dir_all(root.join(name)).unwrap();
        // A sparse file, so an index past the cap takes no disk.
        std::fs::File::create(root.join(name).join("segment"))
            .unwrap()
            .set_len(INDEX_CAP_BYTES + 1)
            .unwrap();
    }
    std::fs::write(root.join("ses_carried/carried.ses_carried"), "{}").unwrap();
    let log = directory.path().join("diagnostics.log");
    let place = IndexPlace {
        root: root.clone(),
        in_use: Vec::new(),
        diagnostics: Diagnostics::open(log.clone(), 64 * 1024),
    };
    let session = Identifier::try_from("ses_1").unwrap();
    let launch = provider(&directory.path().join("gate"));
    let _prepared = prepare(&launch, session, 1, Lines::default(), &place, None).unwrap();

    assert!(root.join("ses_carried").is_dir());
    assert!(!root.join("ses_old").exists());
    let recorded = || std::fs::read_to_string(&log).unwrap_or_default();
    until("the removal is recorded", || {
        recorded().contains("session.index_removed")
    })
    .await;
    let lines = recorded();
    assert!(lines.contains("ses_old") && lines.contains("index_cap"));
    assert!(!lines.contains("ses_carried"));
}

/// One start records every removal, the index it could not remove, and the carry it dropped, and
/// still starts; its own index stays however large the others are.
#[cfg(unix)]
#[tokio::test]
async fn a_start_records_a_failed_removal_beside_the_others_and_a_dropped_carry() {
    use std::os::unix::fs::PermissionsExt;

    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("indexes");
    for (name, bytes) in [("ses_a", 1), ("ses_b", 1), ("ses_1", INDEX_CAP_BYTES + 1)] {
        std::fs::create_dir_all(root.join(name)).unwrap();
        std::fs::File::create(root.join(name).join("sparse"))
            .unwrap()
            .set_len(bytes)
            .unwrap();
    }
    for at in 0..=256 {
        std::fs::write(root.join(format!("continues.ses_w{at}")), "ses_gone").unwrap();
    }
    let locked = root.join("ses_a");
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o500)).unwrap();
    let log = directory.path().join("diagnostics.log");
    let place = IndexPlace {
        root: root.clone(),
        in_use: Vec::new(),
        diagnostics: Diagnostics::open(log.clone(), 64 * 1024),
    };
    let session = Identifier::try_from("ses_1").unwrap();
    let launch = provider(&directory.path().join("gate"));
    let prepared = prepare(&launch, session, 1, Lines::default(), &place, None);
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).unwrap();

    assert!(prepared.is_ok());
    assert!(root.join("ses_1/sparse").is_file());
    assert!(!root.join("ses_b").exists());
    let recorded = |event: &str, of: &str, reason: &str| {
        std::fs::read_to_string(&log)
            .unwrap_or_default()
            .lines()
            .any(|line| [event, of, reason].iter().all(|part| line.contains(part)))
    };
    until("the start is recorded", || {
        recorded("session.index_removed", "ses_b", "index_cap")
            && recorded("session.index_remove_failed", "ses_a", "PermissionDenied")
            && recorded("session.carry_dropped", "ses_w", "waiting_bound")
    })
    .await;
}
