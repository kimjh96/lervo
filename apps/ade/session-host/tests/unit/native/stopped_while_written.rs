//! A delivered turn whose provider ends while the turn is still being written to it.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use lervo_session_stream::family::Inputs;
use tokio::sync::{mpsc, watch};

use super::{Lines, STEP, begun, running, until};
use crate::diagnostics::Diagnostics;
use crate::native::{Ask, FirstInput, Surroundings};
use crate::rooms::{Room, RoomWork};
use crate::session::{Command, Delivery, SessionHandle};
use crate::turns::Turns;

/// More than a pipe holds, so a provider that reads nothing holds the write up.
const TURN_BYTES: usize = 2_000_000;

/// Ends the provider while the session writes a turn to it, as `ends` does, and answers the code
/// the turn went back with.
async fn returned(ends: impl AsyncFnOnce(&Turns, &SessionHandle, &Path)) -> String {
    let directory = tempfile::tempdir().unwrap();
    let gate = directory.path().join("gate");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let (work, mut done) = mpsc::unbounded_channel();
    let (_asks, ask) = watch::channel(Ask::GoOn);
    let around = Surroundings {
        watchers: crate::watch::spawn(),
        room: Room {
            work,
            turns: Arc::clone(&turns),
            unnoted: Arc::default(),
        },
        ask,
        inputs: Inputs::default(),
    };
    let reads_nothing = running("while [ ! -e \"$0\" ]; do sleep 0.02; done", &gate);
    let handle = begun(
        directory.path(),
        &reads_nothing,
        Lines::default(),
        around,
        FirstInput::Other,
        Diagnostics::disabled(),
    );
    let turn = Command::Deliver(Delivery {
        delivery_id: "dlv".to_owned(),
        text: "x".repeat(TURN_BYTES),
        arrived: turns.arrived(),
    });
    assert!(handle.send(turn).await);
    until("the turn is being written", || !turns.running().is_empty()).await;
    ends(&turns, &handle, &gate).await;
    loop {
        let work = tokio::time::timeout(STEP, done.recv()).await.unwrap();
        match work.unwrap() {
            RoomWork::Unwritten { delivery_id, code } => {
                assert_eq!(delivery_id, "dlv");
                return code;
            }
            RoomWork::Written { .. } => panic!("the provider reads nothing"),
            _ => {}
        }
    }
}

/// The stop's two seconds are over: its provider is ended.
async fn force(handle: &SessionHandle) {
    // The write is under way once its bytes filled the pipe.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(handle.brake().unwrap().force().await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn returns_a_turn_as_stopped_whose_provider_the_stop_ended() {
    let code = returned(async |turns, handle, _| {
        turns.stop("ses_1");
        force(handle).await;
    });
    assert_eq!(code.await, "owner_stopped");
}

/// The words lift the stop for what comes after them only.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn returns_it_as_stopped_also_once_the_owners_next_words_lifted_the_stop() {
    let code = returned(async |turns, handle, _| {
        turns.stop("ses_1");
        turns.go_on("ses_1");
        force(handle).await;
    });
    assert_eq!(code.await, "owner_stopped");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn returns_a_turn_as_cut_off_whose_provider_ended_by_itself() {
    let code = returned(async |_, _, gate| std::fs::write(gate, "").unwrap());
    assert_eq!(code.await, "session_ended");
}
