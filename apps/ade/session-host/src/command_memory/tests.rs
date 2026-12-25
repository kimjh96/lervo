//! The watch against real providers whose commands hold a few tens of megabytes.

// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::collections::BTreeSet;
use std::process::{self, Child, Stdio};
use std::sync::Arc;
use std::time::Duration;

use lervo_session_core::ports::{
    CommandOutcome, CommandOutgrew, ConversationMode, Core, Decoded, Failure, FailureCode, Launch,
    StreamDecoder,
};
use lervo_session_protocol::Identifier;
use lervo_session_protocol::codec::MessageCodec;
use lervo_session_stream::family::{MemoryLook, Unknown};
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

/// A provider whose one command holds about 60 MB until it is ended, and which then waits for its
/// input to close.
fn provider() -> Child {
    let holds = "x=$(head -c 60000000 /dev/zero | tr '\\0' x); kill -STOP $$; echo $x";
    let mut provider = process::Command::new("/bin/bash");
    provider
        .args([
            "-c",
            "/bin/sh -c \"$1\" </dev/null & read -r end",
            "-",
            holds,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null());
    provider.spawn().unwrap()
}

#[tokio::test]
async fn ends_a_command_that_outgrew_and_tells_the_core_and_the_log() {
    let mut running = running();
    let mut provider = provider();
    let _session = running.join(&provider);
    // Half of it is what one command may take.
    let memory = 80 * MEGABYTE;
    tokio::spawn(follow(Arc::downgrade(&running.host), Some(memory)));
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
    tokio::spawn(follow(Arc::downgrade(&running.host), Some(80 * MEGABYTE)));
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
    follow(Arc::downgrade(&running.host), None).await;
    let entry = running.logged("session.command_memory_unwatched").await;
    assert_eq!(entry["cause"], "memory_unknown");
}

#[test]
fn names_why_a_look_left_commands_unjudged() {
    let mut look = MemoryLook {
        near: true,
        outgrown: Vec::new(),
        unknown: BTreeSet::new(),
    };
    assert!(unseen(Some(&look)).is_empty());
    look.unknown = BTreeSet::from([Unknown::Provider, Unknown::Memory]);
    let causes = BTreeSet::from(["command_unmeasured", "provider_unknown"]);
    assert_eq!(unseen(Some(&look)), causes);
    assert_eq!(unseen(None), BTreeSet::from(["process_table_unreadable"]));
}
