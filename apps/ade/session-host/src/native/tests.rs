// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use lervo_session_core::content::ToolStatus;
use lervo_session_core::ports::{ConversationMode, Decoded, Launch, StreamDecoder};
use lervo_session_core::retention::INDEX_CAP_BYTES;
use lervo_session_core::signals::{BackgroundKind, BackgroundTask};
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

mod commands;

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
