//! The watch against real providers whose commands hold a few tens of megabytes.

// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::collections::BTreeSet;
use std::io::Write;
use std::process::{self, Child, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use lervo_session_core::ports::{
    CommandOutcome, CommandOutgrew, ConversationMode, Core, Decoded, Failure, FailureCode, Launch,
    StreamDecoder,
};
use lervo_session_core::transcript::NoticeValue;
use lervo_session_protocol::Identifier;
use lervo_session_protocol::codec::MessageCodec;
use lervo_session_stream::family::{Judgement, Large, MemoryLook};
use lervo_session_transport::handshake::HostIdentity;
use lervo_session_transport::token::Token;
use serde_json::{Map, Value};
use tokio::sync::{mpsc, watch};

use super::{follow, unseen};
use crate::claims::Claims;
use crate::diagnostics::Diagnostics;
use crate::host::{Host, Kept};
use crate::session::{Command, Run, SessionHandle};
use crate::turns::Turns;

const MEGABYTE: u64 = 1024 * 1024;
const PATIENCE: Duration = Duration::from_secs(30);

struct Mute;

impl StreamDecoder for Mute {
    async fn send(&mut self, _: &str) -> (Vec<u8>, Vec<Decoded>) {
        (Vec::new(), Vec::new())
    }

    async fn output(&mut self, _: &[u8]) -> Vec<Decoded> {
        Vec::new()
    }
}

/// A core that passes on what it is told of ended commands.
struct Told(mpsc::UnboundedSender<CommandOutgrew>);

impl Core for Told {
    type Decoder = Mute;

    fn decoder(&self, _: &Launch) -> Mute {
        Mute
    }

    async fn open(
        &self,
        _: &str,
        _: Option<ConversationMode>,
        _: Vec<String>,
    ) -> Result<Launch, Failure> {
        Err(Failure::new(FailureCode::ApplicationUnavailable))
    }

    async fn command(&self, _: &str, _: Map<String, Value>) -> Result<CommandOutcome, Failure> {
        Err(Failure::new(FailureCode::ApplicationUnavailable))
    }

    async fn command_outgrew(&self, outgrew: &CommandOutgrew) {
        let _ = self.0.send(outgrew.clone());
    }
}

struct Running {
    host: Arc<Host<Told>>,
    told: mpsc::UnboundedReceiver<CommandOutgrew>,
    directory: tempfile::TempDir,
}

fn running() -> Running {
    let directory = tempfile::tempdir().unwrap();
    let (tell, told) = mpsc::unbounded_channel();
    let kept = Kept {
        indexes: directory.path().join("indexes"),
        claims: Claims::new(directory.path().join("claims")),
        turns: Turns::open(directory.path().join("turns.json")).0,
    };
    let identity = HostIdentity {
        host_id: "host_test".to_owned(),
        name: "lervo-session-host".to_owned(),
        version: "0.0.0".to_owned(),
    };
    let host = Host::new(
        Told(tell),
        MessageCodec::new().unwrap(),
        Token::generate().unwrap(),
        identity,
        Diagnostics::open(directory.path().join("log"), 64 * 1024),
        kept,
    );
    Running {
        host: Arc::new(host),
        told,
        directory,
    }
}

impl Running {
    /// The first log entry of `event`, which the log's own thread writes.
    async fn logged(&self, event: &str) -> Value {
        let path = self.directory.path().join("log");
        let found = async {
            loop {
                let text = std::fs::read_to_string(&path).unwrap_or_default();
                let mut entries = text
                    .lines()
                    .filter_map(|line| serde_json::from_str(line).ok());
                if let Some(entry) = entries.find(|entry: &Value| entry["event"] == event) {
                    return entry;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        tokio::time::timeout(PATIENCE, found).await.unwrap()
    }

    /// How often the log says that a command was not measured.
    fn unmeasured(&self) -> usize {
        let log = std::fs::read_to_string(self.directory.path().join("log")).unwrap_or_default();
        log.matches("command_unmeasured").count()
    }

    /// Waits until the log says so for the `time`th time.
    async fn says_unmeasured(&self, time: usize) {
        let said = async {
            while self.unmeasured() < time {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        tokio::time::timeout(PATIENCE, said).await.unwrap();
    }

    /// A session that joined with `provider`; its receivers keep its actor's side open.
    fn join(&self, provider: &Child) -> (watch::Sender<Run>, mpsc::Receiver<Command>) {
        let (handle, commands, run) = SessionHandle::new(ConversationMode::Native, 1);
        let handle = handle.with_provider(Some(provider.id()));
        let name = |name: &str| name.parse::<Identifier>().unwrap();
        self.host
            .registry()
            .insert(name("wsp_1"), name("ses_1"), handle);
        (run, commands)
    }
}

/// A provider whose one command holds about 60 MB until it is ended. It starts a second such command
/// for a line of input, and ends what is left when its input closes.
fn provider() -> Child {
    let holds = "x=$(head -c 60000000 /dev/zero | tr '\\0' x); kill -STOP $$; echo $x";
    let mut provider = process::Command::new("/bin/bash");
    provider
        .args([
            "-c",
            "run() { /bin/sh -c \"$1\" </dev/null & }; run \"$1\"; \
             read -r more && run \"$1\"; read -r end; kill -9 $(jobs -p) 2>/dev/null; true",
            "-",
            holds,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null());
    provider.spawn().unwrap()
}

#[tokio::test]
async fn ends_a_command_that_outgrew_and_tells_the_core_the_log_and_the_conversation() {
    let mut running = running();
    let mut provider = provider();
    let (_run, mut commands) = running.join(&provider);
    // Half of it is what one command may take.
    let memory = 80 * MEGABYTE;
    tokio::spawn(follow(
        Arc::downgrade(&running.host),
        Some(memory),
        Large::judge,
    ));
    let told = tokio::time::timeout(PATIENCE, running.told.recv()).await;
    let told = told.unwrap().unwrap();
    assert_eq!(told.session_id, "ses_1");
    assert_eq!(told.limit_bytes, 40 * MEGABYTE);
    assert!(told.bytes > told.limit_bytes && told.ended);
    let entry = running.logged("session.command_outgrew").await;
    assert_eq!(entry["session"], "ses_1");
    assert_eq!(entry["program"], told.program.as_str());
    assert_eq!(entry["megabytes"], told.bytes / MEGABYTE);
    assert_eq!(entry["limitMegabytes"], 40);
    assert_eq!(entry["ended"], 1);
    let shown = tokio::time::timeout(PATIENCE, commands.recv()).await;
    let Some(Command::Notice {
        code, parameters, ..
    }) = shown.unwrap()
    else {
        panic!("the conversation shows no line");
    };
    assert_eq!(code, "command_outgrew_memory");
    let bytes = |bytes: u64| NoticeValue::Integer(i64::try_from(bytes).unwrap());
    let expected = [
        ("bytes", bytes(told.bytes)),
        ("ended", NoticeValue::Flag(true)),
        ("limitBytes", bytes(told.limit_bytes)),
        ("program", NoticeValue::Text(told.program)),
    ];
    let expected = expected.map(|(name, value)| (name.to_owned(), value));
    assert_eq!(parameters, expected.into());
    assert!(provider.try_wait().unwrap().is_none());
    drop(provider.stdin.take());
    provider.wait().unwrap();
}

#[tokio::test]
async fn looks_at_no_session_that_rests_until_it_works() {
    let mut running = running();
    let mut provider = provider();
    let (run, _commands) = running.join(&provider);
    run.send(Run::Free).unwrap();
    tokio::spawn(follow(
        Arc::downgrade(&running.host),
        Some(80 * MEGABYTE),
        Large::judge,
    ));
    // A working session's command of this size ends within a second or two.
    let quiet = tokio::time::timeout(Duration::from_secs(4), running.told.recv()).await;
    assert!(quiet.is_err());
    run.send(Run::Occupied).unwrap();
    let told = tokio::time::timeout(PATIENCE, running.told.recv()).await;
    assert!(told.unwrap().unwrap().ended);
    drop(provider.stdin.take());
    provider.wait().unwrap();
}

#[tokio::test]
async fn says_that_nothing_is_watched_where_the_memory_is_unknown() {
    let running = running();
    follow(Arc::downgrade(&running.host), None, Large::judge).await;
    let entry = running.logged("session.command_memory_unwatched").await;
    assert_eq!(entry["cause"], "memory_unknown");
}

#[tokio::test]
async fn ends_a_command_while_nobody_answers_for_another() {
    let mut running = running();
    let mut provider = provider();
    let _session = running.join(&provider);
    let (ask, mut asked) = mpsc::unbounded_channel();
    let (answer, answered) = std::sync::mpsc::channel::<()>();
    let first = Arc::new(Mutex::new(Some(answered)));
    let judge = move |large: Large| {
        let answered = first.lock().unwrap().take();
        if let Some(answered) = answered {
            ask.send(large.command).unwrap();
            let _ = answered.recv();
        }
        large.judge()
    };
    let memory = Some(80 * MEGABYTE);
    tokio::spawn(follow(Arc::downgrade(&running.host), memory, judge));
    let waiting = tokio::time::timeout(PATIENCE, asked.recv()).await.unwrap();
    // The second command starts only now, so it is a later look that finds it.
    provider.stdin.as_mut().unwrap().write_all(b"\n").unwrap();
    let told = tokio::time::timeout(PATIENCE, running.told.recv()).await;
    assert!(told.unwrap().unwrap().ended);
    let ended = running.logged("session.command_outgrew").await;
    assert_ne!(ended["pid"], waiting.unwrap());
    // The first is judged once somebody answers for it.
    answer.send(()).unwrap();
    let told = tokio::time::timeout(PATIENCE, running.told.recv()).await;
    assert!(told.unwrap().unwrap().ended);
    drop(provider.stdin.take());
    provider.wait().unwrap();
}

#[tokio::test]
async fn says_once_that_a_command_was_not_measured_and_leaves_it() {
    let mut running = running();
    let mut provider = provider();
    let _session = running.join(&provider);
    let (ask, mut asked) = mpsc::unbounded_channel();
    let judge = move |_: Large| {
        let _ = ask.send(());
        Judgement::Unmeasured
    };
    let memory = Some(80 * MEGABYTE);
    tokio::spawn(follow(Arc::downgrade(&running.host), memory, judge));
    for _ in 0..3 {
        let asked = tokio::time::timeout(PATIENCE, asked.recv()).await;
        asked.unwrap().unwrap();
    }
    let entry = running.logged("session.command_memory_unwatched").await;
    assert_eq!(entry["cause"], "command_unmeasured");
    assert_eq!(running.unmeasured(), 1);
    assert!(running.told.try_recv().is_err());
    drop(provider.stdin.take());
    provider.wait().unwrap();
}

#[tokio::test]
async fn says_again_that_a_command_was_not_measured_after_it_was() {
    let running = running();
    let mut provider = provider();
    let _session = running.join(&provider);
    let answers = [Judgement::Unmeasured, Judgement::Within];
    let answers = Arc::new(Mutex::new(answers.into_iter()));
    let judge = move |_: Large| {
        let answer = answers.lock().unwrap().next();
        answer.unwrap_or(Judgement::Unmeasured)
    };
    let memory = Some(80 * MEGABYTE);
    tokio::spawn(follow(Arc::downgrade(&running.host), memory, judge));
    running.says_unmeasured(2).await;
    drop(provider.stdin.take());
    provider.wait().unwrap();
}

#[tokio::test]
async fn says_of_the_next_command_that_it_was_not_measured_once_the_first_is_gone() {
    let running = running();
    let mut provider = provider();
    let _session = running.join(&provider);
    let (ask, mut asked) = mpsc::unbounded_channel();
    let judge = move |large: Large| {
        let _ = ask.send(large.command);
        Judgement::Unmeasured
    };
    let memory = Some(80 * MEGABYTE);
    tokio::spawn(follow(Arc::downgrade(&running.host), memory, judge));
    let first = tokio::time::timeout(PATIENCE, asked.recv()).await.unwrap();
    running.says_unmeasured(1).await;
    let mut kill = process::Command::new("/bin/kill");
    let killed = kill.args(["-9", &first.unwrap().to_string()]).status();
    assert!(killed.unwrap().success());
    provider.stdin.as_mut().unwrap().write_all(b"\n").unwrap();
    running.says_unmeasured(2).await;
    drop(provider.stdin.take());
    provider.wait().unwrap();
}

#[test]
fn names_why_a_look_left_commands_unjudged() {
    let mut look = MemoryLook {
        near: true,
        large: Vec::new(),
        unsure: false,
    };
    assert!(unseen(Some(&look)).is_empty());
    look.unsure = true;
    assert_eq!(unseen(Some(&look)), BTreeSet::from(["provider_unknown"]));
    assert_eq!(unseen(None), BTreeSet::from(["process_table_unreadable"]));
}
