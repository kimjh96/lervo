// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use lervo_session_core::ports::{ConversationMode, Decoded, Launch, StreamDecoder};
use lervo_session_core::status::SessionEvent;
use lervo_session_protocol::Identifier;
use tokio::sync::mpsc;

use super::{FirstInput, IndexPlace, prepare};
use crate::diagnostics::Diagnostics;
use crate::rooms::Room;
use crate::session::SessionHandle;
use crate::turns::Turns;

/// How long a step of the provider may take to show in the session.
const STEP: Duration = Duration::from_secs(5);

/// Decodes the provider's lines `started` and `finished` as its turn's start and finish.
#[derive(Default)]
struct Lines {
    partial: Vec<u8>,
}

impl StreamDecoder for Lines {
    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        (format!("{text}\n").into_bytes(), Vec::new())
    }

    async fn output(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        self.partial.extend_from_slice(bytes);
        let mut decoded = Vec::new();
        while let Some(end) = self.partial.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.partial.drain(..=end).collect();
            let event = match line.trim_ascii() {
                b"started" => SessionEvent::TurnStarted,
                b"finished" => SessionEvent::TurnFinished,
                _ => continue,
            };
            decoded.push(Decoded::Status(event));
        }
        decoded
    }
}

/// A provider that starts a turn at once and finishes it once `gate` exists, then stays.
fn provider(gate: &Path) -> Launch {
    let script =
        "echo started; while [ ! -e \"$0\" ]; do sleep 0.02; done; echo finished; exec cat";
    Launch {
        session_id: "ses_1".to_owned(),
        workspace_id: "wks_1".to_owned(),
        mode: ConversationMode::Native,
        provider: "lines".to_owned(),
        program: "/bin/sh".to_owned(),
        arguments: vec![
            "-c".to_owned(),
            script.to_owned(),
            gate.to_string_lossy().into_owned(),
        ],
        environment: Vec::new(),
        working_directory: std::env::temp_dir(),
        initial_input: None,
        initial_images: Vec::new(),
        environment_remove: Vec::new(),
        transcript: false,
        continues: None,
    }
}

async fn until(what: &str, holds: impl Fn() -> bool) {
    let deadline = tokio::time::Instant::now() + STEP;
    while !holds() {
        assert!(tokio::time::Instant::now() < deadline, "{what}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// The handle tells the session host's successor whether ending it now would cut work: occupied
/// while the provider's turn runs, free once it finished (session-host protocol, "Following an
/// installed session host").
#[cfg(unix)]
#[tokio::test]
async fn frees_the_session_once_its_turn_finished() {
    let directory = tempfile::tempdir().unwrap();
    let gate = directory.path().join("finish");
    let place = IndexPlace {
        root: directory.path().join("indexes"),
        in_use: Vec::new(),
        diagnostics: Diagnostics::disabled(),
    };
    let session = Identifier::try_from("ses_1").unwrap();
    let prepared = prepare(&provider(&gate), session, 1, Lines::default(), &place, None).unwrap();
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let (work, _delivered) = mpsc::unbounded_channel();
    let room = Room {
        work,
        turns: Arc::clone(&turns),
    };
    let handle: SessionHandle = prepared.start(
        crate::watch::spawn(),
        Box::new(|_, _, _| {}),
        room,
        FirstInput::Owner,
    );
    until("the turn starts", || !turns.running().is_empty()).await;
    assert!(handle.is_occupied(), "a running turn occupies the session");
    std::fs::write(&gate, "").unwrap();
    until("the turn finishes", || turns.running().is_empty()).await;
    until("the session is free", || !handle.is_occupied()).await;
    assert!(!handle.is_gone(), "the provider still runs");
}
