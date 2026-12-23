use std::io;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use lervo_session_store::StoreError;

use super::{CarriedIndexes, record, run};
use crate::carried::{Outcome, Pass};
use crate::diagnostics::Diagnostics;

/// What `outcome` leaves in the diagnostics log once `last` is in it.
fn log(directory: &Path, outcome: &Outcome, last: &str) -> String {
    let path = directory.join("diagnostics.log");
    record(outcome, &Diagnostics::open(path.clone(), 1 << 20));
    for _ in 0..500 {
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        if text.contains(last) {
            return text;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("{last} was not recorded");
}

#[test]
fn what_a_pass_did_and_why_a_part_stayed_are_recorded_as_codes() {
    let directory = tempfile::tempdir().unwrap();
    let outcome = Outcome {
        packed: 3,
        shortened: 2,
        freed: 40,
        over: Some(900),
        failed: vec![
            ("ses_1".to_owned(), StoreError::Corrupt { segment: 0 }),
            (
                "ses_2".to_owned(),
                StoreError::Io(io::ErrorKind::PermissionDenied.into()),
            ),
        ],
    };
    let text = log(directory.path(), &outcome, "ses_2");
    for part in [
        "session.carried_reduced",
        "session.carried_over_limit",
        "900",
        "conversation_index_corrupt",
        "PermissionDenied",
    ] {
        assert!(text.contains(part), "{part} in {text}");
    }
    assert!(!text.contains("redacted"), "{text}");
}

#[tokio::test]
async fn a_pass_waits_while_a_carry_changes_the_indexes() {
    let root = tempfile::tempdir().unwrap();
    let indexes = Arc::new(CarriedIndexes::default());
    let (held, carrying) = (Arc::clone(&indexes), std::sync::mpsc::channel::<()>());
    let (done, wait) = carrying;
    let (started, begun) = tokio::sync::oneshot::channel();
    let carry = tokio::task::spawn_blocking(move || {
        let _held = held.hold();
        started.send(()).unwrap();
        wait.recv().unwrap();
    });
    begun.await.unwrap();
    let pass = run(Pass::new(root.path().to_owned(), 0), &indexes);
    tokio::pin!(pass);
    let waited = tokio::time::timeout(Duration::from_millis(100), &mut pass).await;
    assert!(waited.is_err(), "the pass ran during the carry");
    done.send(()).unwrap();
    carry.await.unwrap();
    assert!(pass.await.is_some());
}
