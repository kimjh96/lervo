// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use lervo_session_core::content::ToolStatus;
use lervo_session_core::ports::{ConversationMode, Decoded, Launch, StreamDecoder};
use lervo_session_core::signals::{BackgroundKind, BackgroundTask};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};
use lervo_session_protocol::Identifier;
use lervo_session_stream::family::Inputs;
use tokio::sync::{mpsc, watch};

use super::prepare::Prepared;
use super::{Ask, FirstInput, IndexPlace, Surroundings, prepare};
use crate::diagnostics::Diagnostics;
use crate::rooms::Room;
use crate::session::{Command, Reply, SessionHandle};
use crate::subscriber::{Outgoing, Output};
use crate::turns::Turns;

#[cfg(unix)]
#[path = "../../tests/unit/native/adopted.rs"]
mod adopted;
mod beside;
mod commands;
#[path = "../../tests/unit/native/image_unkept.rs"]
mod image_unkept;
mod index;
#[cfg(unix)]
mod resumed;
mod standing;
mod stopped;
mod stopped_while_saving;
#[cfg(unix)]
#[path = "../../tests/unit/native/stopped_while_written.rs"]
mod stopped_while_written;

/// How long a step of the provider may take to show in the session.
const STEP: Duration = Duration::from_secs(5);

/// Decodes the provider's lines `started` and `finished` as its turn's start and finish, and
/// `ran` as the end of a command. `holds` says that it runs a task in the background.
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
            if line.trim_ascii() == b"ran" {
                let content = Content::ToolActivity {
                    name: "shell".to_owned(),
                    status: ToolStatus::Succeeded,
                    calls: 1,
                    detail: None,
                };
                let input = Input::Item {
                    content,
                    created_at_ms: 0,
                };
                decoded.push(Decoded::Conversation(input));
                continue;
            }
            if line.trim_ascii() == b"holds" {
                let task = BackgroundTask {
                    id: "task".to_owned(),
                    kind: BackgroundKind::Command,
                    description: String::new(),
                    started_at_ms: 0,
                };
                decoded.push(Decoded::Background(vec![task]));
                continue;
            }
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
    running(script, gate)
}

/// The provider `script`, which reads `path` as `$0`.
fn running(script: &str, path: &Path) -> Launch {
    Launch {
        session_id: "ses_1".to_owned(),
        workspace_id: "wks_1".to_owned(),
        mode: ConversationMode::Native,
        provider: "lines".to_owned(),
        program: "/bin/sh".to_owned(),
        arguments: vec![
            "-c".to_owned(),
            script.to_owned(),
            path.to_string_lossy().into_owned(),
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
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let first = FirstInput::Owner {
        arrived: turns.arrived(),
    };
    let handle = started(
        directory.path(),
        &provider(&gate),
        Lines::default(),
        &turns,
        first,
    );
    until("the turn starts", || !turns.running().is_empty()).await;
    assert!(handle.is_occupied(), "a running turn occupies the session");
    std::fs::write(&gate, "").unwrap();
    until("the turn finishes", || turns.running().is_empty()).await;
    until("the session is free", || !handle.is_occupied()).await;
    assert!(!handle.is_gone(), "the provider still runs");
}

/// Starts the session of `launch`, whose first instruction is from `first`.
fn started<D: StreamDecoder>(
    directory: &Path,
    launch: &Launch,
    decoder: D,
    turns: &Arc<Turns>,
    first: FirstInput,
) -> SessionHandle {
    recorded(
        directory,
        launch,
        decoder,
        turns,
        first,
        Diagnostics::disabled(),
    )
}

/// Starts the session as `started` does, and keeps its diagnostics.
fn recorded<D: StreamDecoder>(
    directory: &Path,
    launch: &Launch,
    decoder: D,
    turns: &Arc<Turns>,
    first: FirstInput,
    diagnostics: Diagnostics,
) -> SessionHandle {
    let ask = watch::channel(Ask::GoOn).1;
    asked(directory, launch, decoder, turns, first, diagnostics, ask)
}

/// Starts the session as `recorded` does, whose looks ask `inputs`.
#[cfg(target_os = "macos")]
fn looked_at(
    directory: &Path,
    launch: &Launch,
    turns: &Arc<Turns>,
    diagnostics: Diagnostics,
    inputs: Inputs,
) -> SessionHandle {
    let ask = watch::channel(Ask::GoOn).1;
    let around = around(turns, ask, inputs);
    begun(
        directory,
        launch,
        Lines::default(),
        around,
        FirstInput::Other,
        diagnostics,
    )
}

/// Starts the session as `recorded` does, which hears on `ask` what the session host asks.
fn asked<D: StreamDecoder>(
    directory: &Path,
    launch: &Launch,
    decoder: D,
    turns: &Arc<Turns>,
    first: FirstInput,
    diagnostics: Diagnostics,
    ask: watch::Receiver<Ask>,
) -> SessionHandle {
    let around = around(turns, ask, Inputs::default());
    begun(directory, launch, decoder, around, first, diagnostics)
}

fn begun<D: StreamDecoder>(
    directory: &Path,
    launch: &Launch,
    decoder: D,
    around: Surroundings,
    first: FirstInput,
    diagnostics: Diagnostics,
) -> SessionHandle {
    let prepared = prepared(directory, launch, decoder, diagnostics);
    let started = prepared.start(around, Box::new(|_, _, _| {}), first);
    let handle = started.handle.clone();
    started.go_on();
    handle
}

/// The session of `launch` with its provider running, before its actor runs.
fn prepared<D: StreamDecoder>(
    directory: &Path,
    launch: &Launch,
    decoder: D,
    diagnostics: Diagnostics,
) -> Prepared<D> {
    let place = IndexPlace {
        root: directory.join("indexes"),
        in_use: Vec::new(),
        diagnostics,
    };
    let session = Identifier::try_from(launch.session_id.as_str()).unwrap();
    prepare(launch, session, 1, decoder, &place, None).unwrap()
}

fn around(turns: &Arc<Turns>, ask: watch::Receiver<Ask>, inputs: Inputs) -> Surroundings {
    let (work, _delivered) = mpsc::unbounded_channel();
    let room = Room {
        work,
        turns: Arc::clone(turns),
        unnoted: Arc::default(),
    };
    Surroundings {
        watchers: crate::watch::spawn(),
        room,
        ask,
        inputs,
    }
}

/// Gives the session the owner's `text`, which kept `arrived` when it arrived, and answers where
/// its answer will come.
async fn says(
    handle: &SessionHandle,
    text: &str,
    arrived: u64,
) -> mpsc::UnboundedReceiver<Outgoing> {
    let (sender, answers) = mpsc::unbounded_channel();
    let command = Command::Send {
        request: Identifier::try_from("req_1").unwrap(),
        text: text.to_owned(),
        images: Vec::new(),
        message_id: None,
        arrived,
        pressed_at_ms: 0,
        reply: Reply::new(&Output::new(1, sender)),
    };
    assert!(handle.send(command).await);
    answers
}

/// The answer to a message, with its encoded strings readable.
async fn answer(mut answers: mpsc::UnboundedReceiver<Outgoing>) -> String {
    let answer = tokio::time::timeout(STEP, answers.recv()).await.unwrap();
    let Some(Outgoing::Control { payload, .. }) = answer else {
        panic!("no answer");
    };
    String::from_utf8_lossy(&payload).into_owned()
}
