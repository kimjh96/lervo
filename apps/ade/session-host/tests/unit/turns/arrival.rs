//! A message of the owner's between its arrival and its answer.

// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::sync::Arc;
use std::time::Duration;

use super::super::{MessageOutcome, Phase, Turns};

const ID: &str = "msg_a";

fn open() -> (tempfile::TempDir, Arc<Turns>) {
    let directory = tempfile::tempdir().unwrap();
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    (directory, turns)
}

/// Whether the message is still on its way: nothing is answered of it.
async fn waits(turns: &Turns) -> bool {
    let soon = Duration::from_millis(20);
    let asked = tokio::time::timeout(soon, turns.message_outcome(ID)).await;
    asked.is_err()
}

#[tokio::test]
async fn answers_for_a_message_once_its_own_answer_was_given() {
    for (written, outcome) in [
        (true, MessageOutcome::Written),
        (false, MessageOutcome::Returned),
    ] {
        let (_directory, turns) = open();
        let arrival = turns.arrives(ID);
        assert!(waits(&turns).await);
        arrival.answered(written);
        drop(arrival);
        assert_eq!(turns.message_outcome(ID).await, outcome);
    }
}

#[tokio::test]
async fn keeps_what_the_ledger_knows_over_the_answer() {
    let (_directory, turns) = open();
    let arrival = turns.arrives(ID);
    turns.reached(ID, "ses_a", Phase::Written).await;
    arrival.answered(false);
    drop(arrival);
    assert_eq!(turns.message_outcome(ID).await, MessageOutcome::Written);
}

#[tokio::test]
async fn never_had_a_message_whose_every_arrival_ended_without_an_answer() {
    let (_directory, turns) = open();
    let first = turns.arrives(ID);
    let again = turns.arrives(ID);
    drop(first);
    assert!(waits(&turns).await, "the second is on its way");
    drop(again);
    assert_eq!(turns.message_outcome(ID).await, MessageOutcome::Absent);
}
