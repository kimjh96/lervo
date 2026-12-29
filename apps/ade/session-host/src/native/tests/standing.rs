//! Whether a session stands still for the next program of the session host.

use std::sync::Arc;

use lervo_session_core::ports::{CarriedDecoder, Decoded, StreamDecoder};
use tokio::sync::watch;

use super::{Lines, asked, provider, until};
use crate::diagnostics::Diagnostics;
use crate::native::{Ask, FirstInput, Stood};
use crate::turns::Turns;

/// `Lines`, which the next program can take up at any moment.
#[derive(Default)]
struct Carried(Lines);

impl StreamDecoder for Carried {
    fn carry(&self) -> Result<CarriedDecoder, &'static str> {
        Ok(CarriedDecoder {
            provider: "lines".to_owned(),
            session_id: "ses_1".to_owned(),
            in_turn: false,
            stop_input: None,
            unsure: false,
            outdated: false,
        })
    }

    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        self.0.send(text).await
    }

    async fn output(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        self.0.output(bytes).await
    }
}

/// A turn the owner stopped keeps its session busy until it ends, and no longer. What it then
/// leaves holds no start time in UTC where an earlier version reads one in the host's zone.
#[cfg(unix)]
#[tokio::test]
async fn stands_still_once_the_turn_the_owner_stopped_has_ended() {
    let directory = tempfile::tempdir().unwrap();
    let gate = directory.path().join("finish");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let first = FirstInput::Owner {
        arrived: turns.arrived(),
    };
    let (ask, hears) = watch::channel(Ask::GoOn);
    let handle = asked(
        directory.path(),
        &provider(&gate),
        Carried::default(),
        &turns,
        first,
        Diagnostics::disabled(),
        hears,
    );
    until("the turn starts", || turns.turn("ses_1").is_some()).await;
    handle.brake().unwrap().set_stopping(turns.turn("ses_1"));
    let standing = handle.standing().unwrap();
    ask.send_replace(Ask::Stand);
    until("the stop holds the session", || {
        *standing.borrow() == Stood::Busy("turn_stopping")
    })
    .await;
    std::fs::write(&gate, "").unwrap();
    until("the session stands still", || {
        *standing.borrow() == Stood::Still
    })
    .await;
    ask.send_replace(Ask::Leave);
    until("the session is left", || {
        matches!(*standing.borrow(), Stood::Left(_))
    })
    .await;
    let Stood::Left(left) = standing.borrow().clone() else {
        panic!("it was left");
    };
    let left = serde_json::to_value(&*left).unwrap();
    assert!(left["family"].is_null(), "an earlier version misreads it");
}
