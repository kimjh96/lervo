// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use lervo_session_core::content::ToolStatus;
use lervo_session_core::ports::{ConversationMode, Decoded, Launch, StreamDecoder};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};
use lervo_session_protocol::Identifier;
use tokio::sync::{Notify, mpsc};

use super::{FirstInput, IndexPlace, prepare};
use crate::diagnostics::Diagnostics;
use crate::rooms::Room;
use crate::session::{Command, Reply, SessionHandle};
use crate::subscriber::{Outgoing, Output};
use crate::turns::Turns;

/// How long a step of the provider may take to show in the session.
const STEP: Duration = Duration::from_secs(5);

/// Decodes the provider's lines `started` and `finished` as its turn's start and finish, and
/// `ran` as the end of a command.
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

/// Notes each message the core is asked to encode, and holds `held words` until `release`.
#[derive(Clone, Default)]
struct Asked {
    asked: Arc<Mutex<Vec<String>>>,
    release: Arc<Notify>,
}

impl StreamDecoder for Asked {
    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        self.asked.lock().unwrap().push(text.to_owned());
        if text == "held words" {
            self.release.notified().await;
        }
        (format!("{text}\n").into_bytes(), Vec::new())
    }

    async fn output(&mut self, _bytes: &[u8]) -> Vec<Decoded> {
        Vec::new()
    }
}

/// A provider that starts a turn at once and finishes it once `gate` exists, then stays.
fn provider(gate: &Path) -> Launch {
    let script =
        "echo started; while [ ! -e \"$0\" ]; do sleep 0.02; done; echo finished; exec cat";
    running(script, gate)
}

/// A provider that keeps what it is given in `file`, and shows it, so its output stays open.
fn keeping(file: &Path) -> Launch {
    running("exec tee \"$0\"", file)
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

/// Starts the session `ses_1` of `launch`, whose first instruction is from `first`.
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
    let place = IndexPlace {
        root: directory.join("indexes"),
        in_use: Vec::new(),
        diagnostics,
    };
    let session = Identifier::try_from("ses_1").unwrap();
    let prepared = prepare(launch, session, 1, decoder, &place, None).unwrap();
    let (work, _delivered) = mpsc::unbounded_channel();
    let room = Room {
        work,
        turns: Arc::clone(turns),
    };
    prepared.start(crate::watch::spawn(), Box::new(|_, _, _| {}), room, first)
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

/// Words that lift a stop lift it only for themselves: a message that arrived before the stop is
/// not written, and the core is not asked for it (core link, "Turns the core starts").
#[cfg(unix)]
#[tokio::test]
async fn writes_no_message_stopped_after_it_arrived_once_later_words_lifted_the_stop() {
    let directory = tempfile::tempdir().unwrap();
    let kept = directory.path().join("kept");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let decoder = Asked::default();
    let handle = started(
        directory.path(),
        &keeping(&kept),
        decoder.clone(),
        &turns,
        FirstInput::Other,
    );
    let waiting = turns.arrived();
    assert!(turns.stop("ses_1"));
    let next = turns.go_on("ses_1");
    let refused = answer(says(&handle, "stopped words", waiting).await).await;
    assert!(refused.contains("application_timeout"), "{refused}");
    let sent = answer(says(&handle, "next words", next.arrived).await).await;
    assert!(sent.contains("session.sent"), "{sent}");
    assert_eq!(*decoder.asked.lock().unwrap(), ["next words"]);
    until("the provider has the next words", || {
        std::fs::read_to_string(&kept).is_ok_and(|text| text == "next words\n")
    })
    .await;
}

/// A stop while the core encodes the message holds for it when the core answers, although later
/// words lifted the stop meanwhile.
#[cfg(unix)]
#[tokio::test]
async fn writes_no_message_stopped_while_the_core_encoded_it() {
    let directory = tempfile::tempdir().unwrap();
    let kept = directory.path().join("kept");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let decoder = Asked::default();
    let handle = started(
        directory.path(),
        &keeping(&kept),
        decoder.clone(),
        &turns,
        FirstInput::Other,
    );
    let held = says(&handle, "held words", turns.arrived()).await;
    until("the core is asked", || {
        !decoder.asked.lock().unwrap().is_empty()
    })
    .await;
    assert!(turns.stop("ses_1"));
    let next = turns.go_on("ses_1");
    decoder.release.notify_one();
    let refused = answer(held).await;
    assert!(refused.contains("application_timeout"), "{refused}");
    let sent = answer(says(&handle, "next words", next.arrived).await).await;
    assert!(sent.contains("session.sent"), "{sent}");
    until("the provider has the next words", || {
        std::fs::read_to_string(&kept).is_ok_and(|text| text == "next words\n")
    })
    .await;
}

/// The owner's first instruction keeps the mark it took when it arrived: a stop while the session
/// was prepared holds for it after later words lifted the stop.
#[cfg(unix)]
#[tokio::test]
async fn writes_no_first_instruction_stopped_while_the_session_was_prepared() {
    let directory = tempfile::tempdir().unwrap();
    let kept = directory.path().join("kept");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let decoder = Asked::default();
    let mut launch = keeping(&kept);
    launch.initial_input = Some("first words".to_owned());
    let first = FirstInput::Owner {
        arrived: turns.arrived(),
    };
    assert!(turns.stop("ses_1"));
    let next = turns.go_on("ses_1");
    let handle = started(directory.path(), &launch, decoder.clone(), &turns, first);
    let sent = answer(says(&handle, "next words", next.arrived).await).await;
    assert!(sent.contains("session.sent"), "{sent}");
    assert_eq!(*decoder.asked.lock().unwrap(), ["next words"]);
    until("the provider has the next words", || {
        std::fs::read_to_string(&kept).is_ok_and(|text| text == "next words\n")
    })
    .await;
}

/// A provider in the middle of a turn: one command left a program and ended, another program made
/// itself a daemon, and a third command still runs in the background. It writes their numbers to
/// `$0` and tells that the first command ended.
const COMMANDS: &str = r#"exec python3 -c '
import subprocess, sys
def shell(command):
    return subprocess.Popen(["/bin/sh", "-c", command], start_new_session=True)
wait = "import time; time.sleep(60)"
daemon = "import os, time; os.setsid(); time.sleep(60)"
path = sys.argv[1]
for program in (wait, daemon):
    text = "python3 -c \"" + program + "\" >/dev/null 2>&1 & echo $! >>" + path
    shell(text).wait()
running = shell("python3 -c \"" + wait + "\" >/dev/null 2>&1 & echo $! >>" + path + "; wait")
print("started", flush=True)
sys.stdin.readline()
print("ran", flush=True)
sys.stdin.read()
' "$0""#;

#[cfg(unix)]
fn runs(pid: u32) -> bool {
    kill("-0", pid)
}

/// Sends `signal` to `pid`, and answers whether it was there.
#[cfg(unix)]
fn kill(signal: &str, pid: u32) -> bool {
    let mut kill = std::process::Command::new("/bin/kill");
    kill.args([signal, &pid.to_string()]);
    kill.output().unwrap().status.success()
}

/// What a finished command left ends while the turn runs on, and what still runs in the
/// background or made itself a daemon stays; the diagnostics log says so (session-host protocol,
/// "The diagnostics log").
#[cfg(unix)]
#[tokio::test]
async fn ends_what_a_finished_command_left_while_the_turn_runs_on() {
    let directory = tempfile::tempdir().unwrap();
    let kept = directory.path().join("programs");
    let log = directory.path().join("diagnostics.jsonl");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let handle = recorded(
        directory.path(),
        &running(COMMANDS, &kept),
        Lines::default(),
        &turns,
        FirstInput::Other,
        Diagnostics::open(log.clone(), 65536),
    );
    let programs = || -> Vec<u32> {
        let text = std::fs::read_to_string(&kept).unwrap_or_default();
        text.lines().filter_map(|line| line.parse().ok()).collect()
    };
    until("the commands ran", || programs().len() == 3).await;
    until("the session is in its turn", || handle.is_occupied()).await;
    // Each program is itself by now, and nothing ends one before a command ended.
    tokio::time::sleep(Duration::from_millis(700)).await;
    let programs = programs();
    assert!(programs.iter().all(|pid| runs(*pid)));
    let sent = answer(says(&handle, "go on", turns.arrived()).await).await;
    assert!(sent.contains("session.sent"), "{sent}");
    let deadline = tokio::time::Instant::now() + STEP;
    while runs(programs[0]) && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tokio::time::sleep(Duration::from_millis(700)).await;
    let still: Vec<bool> = programs.iter().map(|pid| runs(*pid)).collect();
    let occupied = handle.is_occupied();
    handle.send(Command::Stop).await;
    let ended = handle.ended_within(STEP).await;
    let background = runs(programs[2]);
    kill("-9", programs[1]);
    assert_eq!(still, [false, true, true]);
    assert!(occupied, "the turn runs on");
    assert!(ended, "the session ends");
    assert!(!background, "background work ends with its session");
    let log = std::fs::read_to_string(&log).unwrap();
    assert!(log.contains("session.programs_ended"), "{log}");
    assert!(log.contains("\"reason\":\"daemon\""), "{log}");
}
