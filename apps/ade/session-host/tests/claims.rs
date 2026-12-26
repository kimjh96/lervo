//! Two session hosts that serve from different state directories share the user's claims, so the
//! second refuses a provider session the first runs instead of resuming it beside the first.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use std::io::BufRead;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use lervo_session_core::ports::{
    CommandOutcome, ConversationMode, Core, Disconnected, Failure, FailureCode, Launch,
};
use lervo_session_host::paths::Layout;
use lervo_session_host::serve::{ServeError, run};
use lervo_session_protocol::codec::MessageCodec;
use lervo_session_protocol::{ClientMessage, HostMessage};
use lervo_session_transport::client::{ClientIdentity, hello};
use lervo_session_transport::framed::{FrameReader, FrameWriter, Incoming};
use lervo_session_transport::handshake::HostIdentity;
use lervo_session_transport::token;
use serde_json::{Map, Value, json};
use tokio::net::UnixStream;
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::sync::oneshot;

/// A core that resumes the same provider session for every open, as `lervo workspace open` does
/// for a workspace that one store records. It keeps the claims each request named. Once
/// `rested` names a session, it takes that one for at rest and answers with one that continues it,
/// which only its first launch names once `names_once` is set, as cores before #2403 do.
#[derive(Clone, Default)]
struct SharedStore {
    named: Arc<Mutex<Vec<Value>>>,
    rested: Arc<Mutex<Option<&'static str>>>,
    names_once: Arc<AtomicBool>,
}

impl Core for SharedStore {
    type Decoder = Disconnected;

    fn decoder(&self, _launch: &Launch) -> Disconnected {
        Disconnected
    }

    async fn open(
        &self,
        workspace_id: &str,
        _mode: Option<ConversationMode>,
        claimed: Vec<String>,
    ) -> Result<Launch, Failure> {
        let earlier_opens = {
            let mut named = self.named.lock().unwrap();
            named.push(json!(claimed));
            named.len() - 1
        };
        let rested = *self.rested.lock().unwrap();
        let names = earlier_opens == 0 || !self.names_once.load(Ordering::Relaxed);
        Ok(Launch {
            session_id: rested.map_or("ses_held", |_| "ses_next").to_owned(),
            workspace_id: workspace_id.to_owned(),
            mode: ConversationMode::Cli,
            program: "/bin/sh".to_owned(),
            arguments: vec!["-c".to_owned(), "while read line; do :; done".to_owned()],
            environment: Vec::new(),
            working_directory: std::env::temp_dir(),
            provider: "fake".to_owned(),
            initial_input: None,
            initial_images: Vec::new(),
            environment_remove: Vec::new(),
            transcript: false,
            continues: rested.filter(|_| names).map(str::to_owned),
        })
    }

    async fn command(
        &self,
        _command: &str,
        arguments: Map<String, Value>,
    ) -> Result<CommandOutcome, Failure> {
        self.named
            .lock()
            .unwrap()
            .push(arguments["claimedSessionDigests"].clone());
        Err(Failure::new(FailureCode::ApplicationUnavailable))
    }
}

struct Served {
    layout: Layout,
    core: SharedStore,
    stop: oneshot::Sender<()>,
    serving: tokio::task::JoinHandle<Result<(), ServeError>>,
}

impl Served {
    async fn start(root: &Path, claims: &Path) -> Self {
        let mut layout = Layout::at(root);
        layout.claims = claims.to_path_buf();
        let (stop, stopped) = oneshot::channel::<()>();
        let core = SharedStore::default();
        let serving = {
            let (layout, core) = (layout.clone(), core.clone());
            tokio::spawn(async move {
                let identity = HostIdentity {
                    host_id: "host_test".to_owned(),
                    name: "lervo-session-host".to_owned(),
                    version: "0.1.0".to_owned(),
                };
                run(&layout, core, identity, async {
                    let _ = stopped.await;
                })
                .await
            })
        };
        for _ in 0..200 {
            if layout.token.exists() && UnixStream::connect(&layout.socket).await.is_ok() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        Self {
            layout,
            core,
            stop,
            serving,
        }
    }

    async fn end(self) {
        self.stop.send(()).unwrap();
        self.serving.await.unwrap().unwrap();
    }
}

/// Longer than a start waits for a process that holds its session to end.
const ANSWER_DEADLINE: Duration = Duration::from_secs(60);

struct Client {
    reader: FrameReader<OwnedReadHalf>,
    writer: FrameWriter<OwnedWriteHalf>,
    codec: MessageCodec,
}

impl Client {
    async fn connect(layout: &Layout) -> Self {
        let (read, write) = UnixStream::connect(&layout.socket)
            .await
            .unwrap()
            .into_split();
        let mut client = Self {
            reader: FrameReader::new(read),
            writer: FrameWriter::new(write),
            codec: MessageCodec::new().unwrap(),
        };
        let identity = ClientIdentity {
            name: "lervo-ade".to_owned(),
            version: "0.1.0".to_owned(),
        };
        let token = token::read(&layout.token).unwrap();
        hello(
            &mut client.reader,
            &mut client.writer,
            &client.codec,
            &token,
            &identity,
        )
        .await
        .unwrap();
        client
    }

    async fn post(&mut self, message: Value) {
        let message: ClientMessage = serde_json::from_value(message).unwrap();
        self.writer.control(&message).await.unwrap();
    }

    /// Sends `message` and returns its answer, skipping the session's status and terminal output.
    async fn request(&mut self, message: Value) -> HostMessage {
        self.post(message).await;
        loop {
            let incoming = tokio::time::timeout(ANSWER_DEADLINE, self.reader.next())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            if let Incoming::Control(payload) = incoming {
                match self.codec.decode_host(&payload).unwrap() {
                    HostMessage::SessionStatusMessage(_) => {}
                    answer => return answer,
                }
            }
        }
    }

    async fn open(&mut self, request: &str) -> HostMessage {
        self.request(
            json!({"kind": "session.open", "requestId": request, "workspaceId": "wks_held"}),
        )
        .await
    }
}

/// Asserts the answer refuses the session because another session host runs it.
fn assert_held_elsewhere(answer: &HostMessage) {
    assert_refused(answer, "session_held_elsewhere");
}

/// Asserts the answer refuses the start with `reason`.
fn assert_refused(answer: &HostMessage, reason: &str) {
    let HostMessage::RequestFailedMessage(failed) = answer else {
        panic!("expected request.failed, got {answer:?}")
    };
    let failed = serde_json::to_value(failed).unwrap();
    assert_eq!(failed["code"], "session_start_failed");
    assert_eq!(failed["parameters"]["reason"], reason);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_host_refuses_a_session_another_host_runs() {
    let directory = tempfile::tempdir().unwrap();
    let claims = directory.path().join("claims");
    let first = Served::start(&directory.path().join("first"), &claims).await;
    let second = Served::start(&directory.path().join("second"), &claims).await;

    let mut owner = Client::connect(&first.layout).await;
    assert!(matches!(
        owner.open("req_1").await,
        HostMessage::SessionOpenedMessage(_)
    ));

    let mut other = Client::connect(&second.layout).await;
    assert_held_elsewhere(&other.open("req_2").await);
    // The writer thread appends in the background, so wait for the refusal's entry; on a slow
    // runner the answer arrives first (2026-11-29).
    let mut diagnostics = String::new();
    for _ in 0..500 {
        diagnostics = std::fs::read_to_string(&second.layout.diagnostics).unwrap_or_default();
        if diagnostics.contains(r#""event":"session.refused""#) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(diagnostics.contains(r#""event":"session.refused""#));
    assert!(!diagnostics.contains(r#""event":"session.started""#));
    // The host that runs the session still answers with it.
    assert!(matches!(
        owner.open("req_3").await,
        HostMessage::SessionOpenedMessage(_)
    ));

    // Once the first host's provider ends, the second host may run the session.
    owner
        .post(json!({"kind": "session.stop", "requestId": "req_4", "sessionId": "ses_held"}))
        .await;
    let mut reopened = None;
    for attempt in 0..100 {
        match other.open(&format!("req_open_{attempt}")).await {
            HostMessage::SessionOpenedMessage(opened) => {
                reopened = Some(opened);
                break;
            }
            refused => assert_held_elsewhere(&refused),
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(reopened.is_some(), "the second host never took the session");
    assert_held_elsewhere(&owner.open("req_5").await);

    second.end().await;
    first.end().await;
}

/// Without the names, a core that shares the first host's records takes its working session for one
/// at rest, and may start another in its place or remove its record (pli_fe17f1dc).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_open_and_a_join_name_the_sessions_another_host_runs() {
    let directory = tempfile::tempdir().unwrap();
    let claims = directory.path().join("claims");
    let first = Served::start(&directory.path().join("first"), &claims).await;
    let second = Served::start(&directory.path().join("second"), &claims).await;
    // SHA-256 of "ses_held", which the core computes from the session it recorded.
    let held = json!(["5f2f937b6fb1a854f79ed6d8603191518d3c0901f1b0fe15f42cbb21f2cbda35"]);
    let join = |request: &str| {
        json!({
            "kind": "application.command",
            "requestId": request,
            "command": "room.join",
            "arguments": {"workspaceId": "wks_held", "agentId": "agt_arin"},
        })
    };

    let mut owner = Client::connect(&first.layout).await;
    owner.open("req_1").await;
    let mut other = Client::connect(&second.layout).await;
    other.open("req_2").await;
    other.request(join("req_3")).await;
    owner.request(join("req_4")).await;

    assert_eq!(*second.core.named.lock().unwrap(), [held.clone(), held]);
    // The host that runs the session names it as its own (`runningSessionIds`), not as another's.
    assert_eq!(*first.core.named.lock().unwrap(), [json!([]), json!([])]);

    second.end().await;
    first.end().await;
}

/// Opens until the session `wanted` starts, as each refusal says `session_held_elsewhere`.
async fn opens_once_free(client: &mut Client, wanted: &str) {
    for attempt in 0..100 {
        match client.open(&format!("req_free_{attempt}")).await {
            HostMessage::SessionOpenedMessage(opened) => {
                assert_eq!(serde_json::to_value(opened).unwrap()["sessionId"], wanted);
                return;
            }
            refused => assert_held_elsewhere(&refused),
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("{wanted} never started");
}

/// The core learns of at most 256 claims, so with more it may take a running session for one at
/// rest and answer with a session that continues it (#2403's review).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_does_not_start_beside_the_claimed_one_it_continues() {
    let directory = tempfile::tempdir().unwrap();
    let claims = directory.path().join("claims");
    let first = Served::start(&directory.path().join("first"), &claims).await;
    let second = Served::start(&directory.path().join("second"), &claims).await;
    for stale in 0..400 {
        std::fs::write(claims.join(format!("{stale:064x}.lock")), "").unwrap();
    }
    let mut owner = Client::connect(&first.layout).await;
    owner.open("req_1").await;

    *second.core.rested.lock().unwrap() = Some("ses_held");
    let mut other = Client::connect(&second.layout).await;
    assert_held_elsewhere(&other.open("req_2").await);

    owner
        .post(json!({"kind": "session.stop", "requestId": "req_3", "sessionId": "ses_held"}))
        .await;
    opens_once_free(&mut other, "ses_next").await;
    // The start let go of the session it continues, so it holds up no other host.
    assert!(matches!(
        owner.open("req_4").await,
        HostMessage::SessionOpenedMessage(_)
    ));

    second.end().await;
    first.end().await;
}

/// A provider outlives a session host that is killed, and no claim says that it runs. The session
/// host keeps the session a refused launch named, so no later open starts beside it either.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_does_not_start_beside_the_unclaimed_process_it_continues() {
    let directory = tempfile::tempdir().unwrap();
    let claims = directory.path().join("claims");
    let host = Served::start(&directory.path().join("host"), &claims).await;
    *host.core.rested.lock().unwrap() = Some("ses_left");
    host.core.names_once.store(true, Ordering::Relaxed);
    // The inner shell names the session and is no child of this process, which serves the host.
    // It ends once the outer one's input closes.
    let mut outer = std::process::Command::new("/bin/sh")
        .args(["-c", "/bin/sh -c 'echo runs; read line; :' ses_left; :"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    // The process table lists it only once it runs, so an open before that would find no holder.
    let mut said = String::new();
    std::io::BufReader::new(outer.stdout.take().unwrap())
        .read_line(&mut said)
        .unwrap();
    assert_eq!(said, "runs\n");

    let mut client = Client::connect(&host.layout).await;
    let refused = [client.open("req_1").await, client.open("req_2").await];
    drop(outer.stdin.take());
    outer.wait().unwrap();
    refused.iter().for_each(assert_held_elsewhere);
    opens_once_free(&mut client, "ses_next").await;

    host.end().await;
}

/// Another session host can write the new session into the records both share while this one runs
/// the session it continues, so this host's core answers with the new one too (pli_51152796).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_does_not_start_beside_the_one_it_continues_in_the_same_host() {
    let directory = tempfile::tempdir().unwrap();
    let claims = directory.path().join("claims");
    let host = Served::start(&directory.path().join("host"), &claims).await;
    let mut client = Client::connect(&host.layout).await;
    client.open("req_1").await;

    *host.core.rested.lock().unwrap() = Some("ses_held");
    let next = |request: &str| json!({"kind": "session.open", "requestId": request, "workspaceId": "wks_next"});
    assert_refused(
        &client.request(next("req_2")).await,
        "continued_session_runs",
    );
    // The refusal leaves the running session and its claim as they were.
    let HostMessage::SessionOpenedMessage(opened) = client.open("req_3").await else {
        panic!("the running session was lost")
    };
    assert_eq!(
        serde_json::to_value(opened).unwrap()["sessionId"],
        "ses_held"
    );
    let other = Served::start(&directory.path().join("other"), &claims).await;
    assert_held_elsewhere(&Client::connect(&other.layout).await.open("req_4").await);

    client
        .post(json!({"kind": "session.stop", "requestId": "req_5", "sessionId": "ses_held"}))
        .await;
    let mut answer = client.request(next("req_6")).await;
    for attempt in 0..100 {
        if matches!(answer, HostMessage::SessionOpenedMessage(_)) {
            break;
        }
        assert_refused(&answer, "continued_session_runs");
        tokio::time::sleep(Duration::from_millis(50)).await;
        answer = client.request(next(&format!("req_next_{attempt}"))).await;
    }
    assert!(matches!(answer, HostMessage::SessionOpenedMessage(_)));

    other.end().await;
    host.end().await;
}
