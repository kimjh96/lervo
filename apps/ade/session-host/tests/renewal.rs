//! A session whose turns follow each other never rests, so its provider starts again before the
//! next delivered turn once it runs on outdated settings (ADR-1076): with nothing cut, no turn
//! lost, and whoever shows the conversation following it on.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use lervo_session_core::ports::{
    CallSink, CommandOutcome, ConversationMode, ConversationNotice, Core, CoreCall, Decoded,
    DeliveredTurn, Failure, FailureCode, Launch, RoomDelivery, RunningTurns, StopHeard,
    StreamDecoder, TurnOutcome, TurnReport,
};
use lervo_session_core::signals::{BackgroundKind, BackgroundTask};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};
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

const SESSION: &str = "ses_arin";
/// How long a step may take on a busy machine.
const STEP: Duration = Duration::from_secs(20);

/// What a `room.join` that names a session to start again answers.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Prepares {
    #[default]
    ThisSession,
    AnotherSession,
    Nothing,
    /// This session, once the provider reported work it started meanwhile.
    OnceBusy,
    /// This session, with a program that is not there.
    NoProgram,
    /// This session, whose conversation the core says a line in while the next run starts and the
    /// disk takes nothing (`Upgraded::holds_the_disk`).
    WhileTheDiskHolds,
    /// This session, whose next run starts once the file `go` is there. `starting` tells of the wait.
    StartsLate,
    /// The same wait, and a next run that takes one turn, says so with the file `taking`, and goes on
    /// once the file `take` is there.
    TakesLate,
    /// The same wait before a program that is not there.
    FailsLate,
    /// This session, whose first run is over only once the file `go` is there, however long that is.
    EndsLate,
}

/// A core whose first launch of a session starts from settings that are outdated by now. Each
/// provider names its launch in its answers: `run1:<words>`.
#[derive(Clone, Default)]
struct Upgraded {
    prepares: Prepares,
    /// Where the provider's scripts leave and look for their files.
    files: PathBuf,
    calls: Arc<OnceLock<CallSink>>,
    joins: Arc<Mutex<Vec<Map<String, Value>>>>,
    reports: Arc<Mutex<Vec<String>>>,
    /// What the core says to the owner's Stop.
    stop_heard: Option<StopHeard>,
    /// A decoder told its session of background work.
    busy: Arc<AtomicBool>,
}

/// The line the core says while the next run starts.
const LINE: &str = "work_mentions";

impl Upgraded {
    /// The file the host writes its turns to before it puts it in place. As a pipe, it holds the
    /// writer until someone reads.
    fn pipe(&self) -> PathBuf {
        Layout::at(self.files.join("host"))
            .turns
            .with_extension("tmp")
    }

    /// Makes the host's next save wait, and says a line that is kept, because its session runs no
    /// provider now, and that the next run shows.
    fn holds_the_disk(&self) {
        let made = std::process::Command::new("mkfifo")
            .arg(self.pipe())
            .status();
        assert!(made.unwrap().success());
        self.calls.get().unwrap()(CoreCall::Notice(ConversationNotice {
            session: SESSION.to_owned(),
            code: LINE.to_owned(),
            parameters: BTreeMap::new(),
            created_at_ms: 1,
        }));
        // The start goes on once the line is kept.
        std::thread::sleep(Duration::from_millis(300));
    }

    /// Lets the disk take what waits. The pipe is moved away before anyone reads it: a save that
    /// still finds it once it is read fails twice on Linux, which syncs no pipe, and its turn goes
    /// back to the core.
    fn lets_the_disk_go(&self) {
        let held = self.files.join("held");
        std::fs::rename(self.pipe(), &held).unwrap();
        // Opening it waits for the save that was held.
        std::thread::spawn(move || {
            let mut held = std::fs::File::open(held).unwrap();
            std::io::copy(&mut held, &mut std::io::sink()).unwrap();
        });
    }
}

/// Answers each line it reads. `waits` answers once the file `go` is there, `leaves` says first that
/// it left work in the background, `later` leaves some once its next start is prepared, and `lingers`
/// makes it take a while to end once asked to.
const PROVIDER: &str = r#"
trap 'touch "$FILES/asked"; [ -e "$FILES/lingers" ] && while [ ! -e "$FILES/go" ]; do sleep 0.05; done; exit 0' TERM
while :; do
  read -r line || { [ $? -gt 128 ] && continue; exit 0; }
  case "$line" in
    waits) while [ ! -e "$FILES/go" ]; do sleep 0.05; done ;;
    leaves) echo holds ;;
    later) (while [ ! -e "$FILES/preparing" ]; do sleep 0.05; done; echo holds) & ;;
    lingers) touch "$FILES/lingers" ;;
  esac
  echo "run$RUN:$line" >> "$FILES/given"
  echo "run$RUN:$line"
done
"#;

struct Lines {
    outdated: bool,
    /// The file the end of its run waits for.
    ends_after: Option<PathBuf>,
    /// Where its run says that it takes its first turn, and looks for the word to go on.
    takes_late: Option<PathBuf>,
    /// Whether a request opened it, whose answer is what tells of the settings.
    opened: bool,
    busy: Arc<AtomicBool>,
    partial: Vec<u8>,
}

impl StreamDecoder for Lines {
    fn settings_outdated(&self) -> bool {
        self.outdated && self.opened
    }

    fn takes_returns(&self) -> bool {
        true
    }

    async fn close(&mut self) -> Option<String> {
        while self.ends_after.as_ref().is_some_and(|file| !file.exists()) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        None
    }

    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        self.opened = true;
        if let Some(files) = self.takes_late.take() {
            std::fs::write(files.join("taking"), "").unwrap();
            let deadline = tokio::time::Instant::now() + STEP;
            while !files.join("take").exists() && tokio::time::Instant::now() < deadline {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
        let bytes = format!("{text}\n").into_bytes();
        (bytes, vec![Decoded::Status(SessionEvent::TurnStarted)])
    }

    async fn send_delivery(&mut self, text: &str, _: &str) -> DeliveredTurn {
        let (bytes, decoded) = self.send(text).await;
        DeliveredTurn::Encoded(bytes, decoded)
    }

    async fn output(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        self.partial.extend_from_slice(bytes);
        let mut decoded = Vec::new();
        while let Some(end) = self.partial.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.partial.drain(..=end).collect();
            let line = String::from_utf8(line).unwrap().trim().to_owned();
            if line == "holds" {
                self.busy.store(true, Ordering::SeqCst);
                decoded.push(Decoded::Background(vec![BackgroundTask {
                    id: "task".to_owned(),
                    kind: BackgroundKind::Command,
                    description: String::new(),
                    started_at_ms: 0,
                }]));
                continue;
            }
            decoded.push(Decoded::Conversation(Input::Item {
                content: Content::AgentMessage(line),
                created_at_ms: 1,
            }));
            decoded.push(Decoded::Status(SessionEvent::TurnFinished));
        }
        decoded
    }
}

impl Core for Upgraded {
    type Decoder = Lines;

    fn decoder(&self, launch: &Launch) -> Lines {
        let run = ("RUN".to_owned(), "1".to_owned());
        let first = launch.environment.contains(&run);
        if !first && self.prepares == Prepares::WhileTheDiskHolds {
            self.holds_the_disk();
        }
        if !first
            && matches!(
                self.prepares,
                Prepares::StartsLate | Prepares::TakesLate | Prepares::FailsLate
            )
        {
            std::fs::write(self.files.join("starting"), "").unwrap();
            // The host asks for a decoder as it starts a run, which nothing else in it waits for.
            let deadline = std::time::Instant::now() + STEP;
            tokio::task::block_in_place(|| {
                while !self.files.join("go").exists() && std::time::Instant::now() < deadline {
                    std::thread::sleep(Duration::from_millis(20));
                }
            });
        }
        Lines {
            outdated: first,
            ends_after: (first && self.prepares == Prepares::EndsLate)
                .then(|| self.files.join("go")),
            takes_late: (!first && self.prepares == Prepares::TakesLate)
                .then(|| self.files.clone()),
            opened: false,
            busy: Arc::clone(&self.busy),
            partial: Vec::new(),
        }
    }

    async fn open(
        &self,
        _: &str,
        _: Option<ConversationMode>,
        _: Vec<String>,
    ) -> Result<Launch, Failure> {
        Err(Failure::new(FailureCode::ApplicationUnavailable))
    }

    async fn command(
        &self,
        _: &str,
        arguments: Map<String, Value>,
    ) -> Result<CommandOutcome, Failure> {
        let renews = arguments.contains_key("renewsSessionId");
        let run = {
            let mut joins = self.joins.lock().unwrap();
            joins.push(arguments);
            joins.len()
        };
        if renews && self.prepares == Prepares::OnceBusy {
            std::fs::write(self.files.join("preparing"), "").unwrap();
            // The session reads what its decoder told before it hears of the prepared start.
            while !self.busy.load(Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
        let session = match self.prepares {
            Prepares::Nothing if renews => {
                return Err(Failure::new(FailureCode::ApplicationFailed));
            }
            Prepares::AnotherSession if renews => "ses_other",
            _ => SESSION,
        };
        Ok(CommandOutcome {
            result: Map::new(),
            launch: Some(Launch {
                session_id: session.to_owned(),
                workspace_id: "wks_1".to_owned(),
                mode: ConversationMode::Native,
                program: match self.prepares {
                    Prepares::NoProgram | Prepares::FailsLate if renews => {
                        "/nowhere/claude".to_owned()
                    }
                    _ => "/bin/sh".to_owned(),
                },
                arguments: vec!["-c".to_owned(), PROVIDER.to_owned()],
                environment: vec![
                    ("RUN".to_owned(), run.to_string()),
                    ("FILES".to_owned(), self.files.display().to_string()),
                ],
                working_directory: std::env::temp_dir(),
                provider: "fake".to_owned(),
                initial_input: None,
                initial_images: Vec::new(),
                environment_remove: Vec::new(),
                transcript: false,
                continues: None,
            }),
        })
    }

    fn report_calls(&self, sink: CallSink, _: RunningTurns) {
        let _ = self.calls.set(sink);
    }

    fn takes_returns(&self) -> bool {
        true
    }

    async fn owner_stopped(&self, _: &str) -> StopHeard {
        self.stop_heard.unwrap_or(StopHeard::Saved)
    }

    async fn report_turn(&self, report: &TurnReport) -> bool {
        let told = match &report.outcome {
            TurnOutcome::Written => format!("written:{}", report.id),
            TurnOutcome::Returned(code) => format!("returned:{}:{code}", report.id),
            TurnOutcome::Unknown(code) => format!("unknown:{}:{code}", report.id),
        };
        self.reports.lock().unwrap().push(told);
        true
    }
}

struct Served {
    core: Upgraded,
    layout: Layout,
    stop: oneshot::Sender<()>,
    serving: tokio::task::JoinHandle<Result<(), ServeError>>,
}

impl Served {
    async fn start(root: &Path, prepares: Prepares) -> Self {
        Self::hearing(root, prepares, StopHeard::Saved).await
    }

    /// Serves with a core that says `stop_heard` to the owner's Stop.
    async fn hearing(root: &Path, prepares: Prepares, stop_heard: StopHeard) -> Self {
        let core = Upgraded {
            prepares,
            stop_heard: Some(stop_heard),
            files: root.to_path_buf(),
            ..Upgraded::default()
        };
        let layout = Layout::at(root.join("host"));
        let (stop, stopped) = oneshot::channel::<()>();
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
        let served = Self {
            core,
            layout,
            stop,
            serving,
        };
        until("the host serves", async || {
            served.layout.token.exists()
                && served.core.calls.get().is_some()
                && UnixStream::connect(&served.layout.socket).await.is_ok()
        })
        .await;
        served
    }

    /// Offers the agent's session a turn that says `words`, which also number it.
    fn deliver(&self, words: &str, session: Option<&str>) {
        self.core.calls.get().unwrap()(CoreCall::Deliver(RoomDelivery {
            delivery_id: words.to_owned(),
            workspace_id: "wks_1".to_owned(),
            agent_id: "agt_arin".to_owned(),
            session_id: session.map(str::to_owned),
            source_session_id: None,
            text: words.to_owned(),
        }));
    }

    /// Waits until the core heard `told`.
    async fn hears(&self, told: &str) {
        until(told, async || {
            self.core
                .reports
                .lock()
                .unwrap()
                .iter()
                .any(|line| line == told)
        })
        .await;
    }

    fn joins(&self) -> Vec<Map<String, Value>> {
        self.core.joins.lock().unwrap().clone()
    }

    /// How the renewals went, in order.
    async fn renewals(&self, count: usize) -> Vec<String> {
        let read = || {
            let log = std::fs::read_to_string(&self.layout.diagnostics).unwrap_or_default();
            let entries = log
                .lines()
                .map(|line| serde_json::from_str::<Value>(line).unwrap());
            entries
                .filter(|entry| entry["event"] == "session.renewal")
                .map(|entry| entry["outcome"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        until("the renewals are recorded", async || read().len() >= count).await;
        read()
    }

    async fn end(self) {
        self.stop.send(()).unwrap();
        self.serving.await.unwrap().unwrap();
    }
}

async fn until(what: &str, mut holds: impl AsyncFnMut() -> bool) {
    let deadline = tokio::time::Instant::now() + STEP;
    while !holds().await {
        assert!(tokio::time::Instant::now() < deadline, "{what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

struct Client {
    reader: FrameReader<OwnedReadHalf>,
    writer: FrameWriter<OwnedWriteHalf>,
    codec: MessageCodec,
}

impl Client {
    async fn connect(layout: &Layout) -> Self {
        let stream = UnixStream::connect(&layout.socket).await.unwrap();
        let (read, write) = stream.into_split();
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

    async fn attach(&mut self) {
        self.post(json!({"kind": "session.attach", "requestId": "req_attach", "sessionId": SESSION, "afterSequence": 0}))
            .await;
    }

    /// The owner presses Stop, and this answers what the host says to it.
    async fn stops(&mut self) -> Value {
        self.post(json!({"kind": "session.interrupt", "requestId": "req_interrupt", "sessionId": SESSION}))
            .await;
        let heard = self
            .heard(|message| message["requestId"] == "req_interrupt")
            .await;
        heard.last().unwrap()["kind"].clone()
    }

    async fn says(&mut self, words: &str) {
        self.post(json!({"kind": "session.send", "requestId": "req_send", "sessionId": SESSION, "text": words}))
            .await;
    }

    /// Reads messages up to the first that `holds`, and answers all of them as JSON.
    async fn heard(&mut self, holds: impl Fn(&Value) -> bool) -> Vec<Value> {
        let mut heard = Vec::new();
        loop {
            let next = tokio::time::timeout(STEP, self.reader.next()).await;
            let Ok(Ok(Some(Incoming::Control(payload)))) = next else {
                panic!("heard only {heard:?}");
            };
            let message: HostMessage = self.codec.decode_host(&payload).unwrap();
            heard.push(serde_json::to_value(message).unwrap());
            if heard.last().is_some_and(&holds) {
                return heard;
            }
        }
    }

    /// What the agent said in the whole conversation.
    async fn said(&mut self) -> Vec<String> {
        self.items("agent_message", "text").await
    }

    /// The codes of the lines the conversation shows of its own.
    async fn notices(&mut self) -> Vec<String> {
        self.items("lervo_notice", "code").await
    }

    /// Whether the conversation shows the line `code`.
    async fn shows(&mut self, code: &str) -> bool {
        self.notices().await.iter().any(|shown| shown == code)
    }

    /// The `field` of each item of `kind`, oldest first.
    async fn items(&mut self, kind: &str, field: &str) -> Vec<String> {
        self.post(json!({"kind": "conversation.range", "requestId": "req_range", "sessionId": SESSION, "direction": "before", "limit": 50}))
            .await;
        let heard = self
            .heard(|message| message["requestId"] == "req_range")
            .await;
        // A session that has not started yet has said nothing.
        let items = heard.last().unwrap()["items"].as_array().cloned();
        let texts = items.into_iter().flatten().filter_map(|item| {
            let text = item[field].as_str().map(str::to_owned);
            text.filter(|_| item["kind"] == kind)
        });
        texts.collect()
    }

    /// Waits until the agent said `words`, and answers all it said.
    async fn hears_say(&mut self, words: &str) -> Vec<String> {
        let deadline = tokio::time::Instant::now() + STEP;
        loop {
            let said = self.said().await;
            if said.iter().any(|text| text == words) {
                return said;
            }
            assert!(tokio::time::Instant::now() < deadline, "{words}: {said:?}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn starts_an_outdated_session_again_before_its_next_turn_without_a_rest() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::ThisSession).await;
    served.deliver("one", None);
    served.hears("written:one").await;
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:one").await;
    client.attach().await;
    client
        .heard(|message| message["kind"] == "session.status")
        .await;

    served.deliver("two", Some(SESSION));
    // Who shows the conversation hears of no end, only to attach again, which finds the new run.
    let heard = client
        .heard(|message| message["kind"] == "session.resync_required")
        .await;
    assert!(
        heard.iter().all(|message| message["status"] != "ended"),
        "{heard:?}"
    );
    client.attach().await;
    // The same conversation goes on: what was said stays, and the new run takes the turn.
    assert_eq!(client.hears_say("run2:two").await, ["run1:one", "run2:two"]);
    let renewing = &served.joins()[1];
    assert_eq!(renewing["renewsSessionId"], json!(SESSION));
    assert_eq!(renewing["runningSessionIds"], json!([SESSION]));

    // The new run is on the settings of now, so the next turn starts nothing.
    served.deliver("three", Some(SESSION));
    assert_eq!(
        client.hears_say("run2:three").await,
        ["run1:one", "run2:two", "run2:three"]
    );
    assert_eq!(served.joins().len(), 2);
    assert_eq!(served.renewals(1).await, ["renewed"]);
    let reports = served.core.reports.lock().unwrap().clone();
    assert_eq!(reports, ["written:one", "written:two", "written:three"]);
    served.end().await;
}

/// Most turns come while the one before them runs, so they never meet a session at rest.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn starts_again_between_a_turn_and_those_that_waited_for_it() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::ThisSession).await;
    served.deliver("waits", None);
    served.hears("written:waits").await;
    for words in ["two", "three", "four"] {
        served.deliver(words, Some(SESSION));
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(served.joins().len(), 1, "a running turn is left alone");
    assert!(!directory.path().join("asked").exists());
    std::fs::write(directory.path().join("go"), "").unwrap();
    let mut client = Client::connect(&served.layout).await;
    // Each once and in order, and only the first of them had the provider start again.
    assert_eq!(
        client.hears_say("run2:four").await,
        ["run1:waits", "run2:two", "run2:three", "run2:four"]
    );
    assert_eq!(served.joins().len(), 2);
    served.hears("written:four").await;
    let reports = served.core.reports.lock().unwrap().clone();
    let written = ["waits", "two", "three", "four"].map(|words| format!("written:{words}"));
    assert_eq!(reports, written);
    served.end().await;
}

/// A conversation only the owner writes in stays on screen, so it never rests either.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn starts_again_before_the_owners_words_too() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::ThisSession).await;
    served.deliver("one", None);
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:one").await;
    client.says("owner").await;
    let heard = client
        .heard(|message| message["requestId"] == "req_send")
        .await;
    assert_eq!(heard.last().unwrap()["kind"], "session.sent");
    assert_eq!(
        client.hears_say("run2:owner").await,
        ["run1:one", "run2:owner"]
    );
    assert_eq!(served.renewals(1).await, ["renewed"]);
    served.end().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn never_ends_a_provider_that_left_work_running() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::ThisSession).await;
    served.deliver("leaves", None);
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:leaves").await;
    served.deliver("two", Some(SESSION));
    client.hears_say("run1:two").await;
    assert_eq!(served.joins().len(), 1);
    served.end().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn goes_on_as_it_is_when_the_core_prepares_no_start_of_this_session() {
    for (prepares, outcome) in [
        (Prepares::Nothing, "not_prepared"),
        (Prepares::AnotherSession, "not_resumed"),
    ] {
        let directory = tempfile::tempdir().unwrap();
        let served = Served::start(directory.path(), prepares).await;
        served.deliver("one", None);
        let mut client = Client::connect(&served.layout).await;
        client.hears_say("run1:one").await;
        served.deliver("two", Some(SESSION));
        client.hears_say("run1:two").await;
        // Asked again after a turn, and what the owner wrote is not held back by it either.
        client.says("owner").await;
        client.hears_say("run1:owner").await;
        assert_eq!(served.renewals(2).await, [outcome, outcome]);
        assert!(!directory.path().join("asked").exists());
        served.end().await;
    }
}

/// What the provider started while its next start was prepared would end with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runs_on_when_it_got_work_while_its_next_start_was_prepared() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::OnceBusy).await;
    served.deliver("later", None);
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:later").await;
    served.deliver("two", Some(SESSION));
    client.hears_say("run1:two").await;
    assert_eq!(served.renewals(1).await, ["occupied"]);
    assert!(!directory.path().join("asked").exists());
    served.end().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn takes_what_comes_while_the_provider_ends_to_the_next_run() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::ThisSession).await;
    served.deliver("lingers", None);
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:lingers").await;
    served.deliver("two", Some(SESSION));
    let asked = directory.path().join("asked");
    until("the provider is asked to end", async || asked.exists()).await;
    client.says("owner").await;
    served.deliver("three", Some(SESSION));
    tokio::time::sleep(Duration::from_millis(100)).await;
    std::fs::write(directory.path().join("go"), "").unwrap();
    client
        .heard(|message| message["requestId"] == "req_send" && message["kind"] == "session.sent")
        .await;
    assert_eq!(
        client.hears_say("run2:three").await,
        ["run1:lingers", "run2:owner", "run2:two", "run2:three"]
    );
    served.end().await;
}

/// The next run shows a line that was kept for it and saves that it did. What waited goes to it
/// before that, so words that come while the disk is slow are not given first.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn gives_what_waited_before_what_comes_while_a_save_waits() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::WhileTheDiskHolds).await;
    served.deliver("lingers", None);
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:lingers").await;
    served.deliver("two", Some(SESSION));
    let asked = directory.path().join("asked");
    until("the provider is asked to end", async || asked.exists()).await;
    client.says("first").await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    std::fs::write(directory.path().join("go"), "").unwrap();
    until("the next run is registered", async || {
        let log = std::fs::read_to_string(&served.layout.diagnostics).unwrap_or_default();
        log.matches("\"session.started\"").count() == 2
    })
    .await;
    client.says("second").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    served.core.lets_the_disk_go();
    client.hears_say("run2:two").await;
    let said = client.hears_say("run2:second").await;
    let place = |words: &str| said.iter().position(|text| text == words);
    assert!(place("run2:first") < place("run2:second"), "{said:?}");
    let shown = async || client.shows(LINE).await;
    until("the kept line shows", shown).await;
    served.end().await;
}

/// How often a busy machine may use up the 2 seconds between the kill and the end of a renewal's wait.
const LATE_KILLS: usize = 2;

/// A provider that does not end when asked is killed in time for the next run, which what waited goes
/// to. A machine too busy for that is no fault of the kill, so another provider is asked then; a kill
/// that always comes too late fails. The turn of a renewal that was late must not be lost either.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn kills_a_provider_that_does_not_end_and_starts_the_next() {
    for late in 0..=LATE_KILLS {
        let directory = tempfile::tempdir().unwrap();
        let served = Served::start(directory.path(), Prepares::ThisSession).await;
        served.deliver("lingers", None);
        let mut client = Client::connect(&served.layout).await;
        client.hears_say("run1:lingers").await;
        served.deliver("two", Some(SESSION));
        let renewals = served.renewals(1).await;
        if renewals == ["renewed"] {
            let said = client.hears_say("run2:two").await;
            assert_eq!(said, ["run1:lingers", "run2:two"]);
            served.end().await;
            return;
        }
        assert_eq!(renewals, ["not_ended"], "after {late} late kills");
        served.hears("returned:two:session_ended").await;
        served.end().await;
    }
    panic!("no kill came in time for the next run");
}

/// The renewal waits no longer for a run that ends too late, and what waited is not lost with it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn gives_back_what_waited_when_the_provider_ends_too_late() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::EndsLate).await;
    served.deliver("one", None);
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:one").await;
    served.deliver("two", Some(SESSION));
    assert_eq!(served.renewals(1).await, ["not_ended"]);
    std::fs::write(directory.path().join("go"), "").unwrap();
    served.hears("returned:two:session_ended").await;
    // The core offers it again, and the agent joins with it as after any end.
    served.deliver("two", Some(SESSION));
    assert_eq!(client.hears_say("run3:two").await, ["run1:one", "run3:two"]);
    served.end().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn gives_back_what_waited_when_the_next_run_does_not_start() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::NoProgram).await;
    served.deliver("one", None);
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:one").await;
    served.deliver("two", Some(SESSION));
    // The core offers it again, and the agent joins with it as after any end.
    served.hears("returned:two:session_ended").await;
    assert_eq!(served.renewals(1).await, ["not_started"]);
    served.deliver("two", Some(SESSION));
    client.hears_say("run3:two").await;
    served.end().await;
}

/// The owner ends the session while it starts again: it stays ended, and nothing is lost unsaid.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stays_ended_when_it_is_stopped_while_the_provider_ends() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::ThisSession).await;
    served.deliver("lingers", None);
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:lingers").await;
    served.deliver("two", Some(SESSION));
    let asked = directory.path().join("asked");
    until("the provider is asked to end", async || asked.exists()).await;
    client
        .post(json!({"kind": "session.stop", "requestId": "req_stop", "sessionId": SESSION}))
        .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    std::fs::write(directory.path().join("go"), "").unwrap();
    served.hears("returned:two:session_ended").await;
    assert_eq!(served.renewals(1).await, ["ended"]);
    assert_eq!(served.joins().len(), 2, "nothing starts in its place");
    served.end().await;
}

/// The first run ended with "two" waiting, and the next one starts once the file `go` is there.
async fn between_runs(
    directory: &Path,
    prepares: Prepares,
    stop_heard: StopHeard,
) -> (Served, Client) {
    let served = Served::hearing(directory, prepares, stop_heard).await;
    served.deliver("one", None);
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:one").await;
    served.deliver("two", Some(SESSION));
    let starting = directory.join("starting");
    until("the next run starts", async || starting.exists()).await;
    (served, client)
}

/// No provider runs while one makes way for the next. A Stop pressed then holds as any other does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn holds_a_stop_pressed_between_the_two_runs() {
    let directory = tempfile::tempdir().unwrap();
    let (served, mut client) =
        between_runs(directory.path(), Prepares::StartsLate, StopHeard::Saved).await;
    // Pressed again, it is answered the same.
    assert_eq!(client.stops().await, "session.interrupted");
    assert_eq!(client.stops().await, "session.interrupted");
    std::fs::write(directory.path().join("go"), "").unwrap();
    served.hears("returned:two:owner_stopped").await;
    assert_eq!(served.renewals(1).await, ["renewed"]);
    served.deliver("three", Some(SESSION));
    served.hears("returned:three:owner_stopped").await;
    // The owner's next words end it, and the turn that went back runs only when it is given again.
    client.says("owner").await;
    assert_eq!(
        client.hears_say("run2:owner").await,
        ["run1:one", "run2:owner"]
    );
    served.end().await;
}

/// The owner's words lift the stop, and what they stopped still does not run.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn returns_what_was_stopped_also_when_the_owner_wrote_before_the_next_run() {
    let directory = tempfile::tempdir().unwrap();
    let (served, mut client) =
        between_runs(directory.path(), Prepares::StartsLate, StopHeard::Saved).await;
    assert_eq!(client.stops().await, "session.interrupted");
    client.says("owner").await;
    // A page asked for on the same connection is answered after the host has the words.
    client.said().await;
    std::fs::write(directory.path().join("go"), "").unwrap();
    client
        .heard(|message| message["requestId"] == "req_send" && message["kind"] == "session.sent")
        .await;
    served.hears("returned:two:owner_stopped").await;
    served.deliver("three", Some(SESSION));
    assert_eq!(
        client.hears_say("run2:three").await,
        ["run1:one", "run2:owner", "run2:three"]
    );
    served.end().await;
}

/// The same when no run follows, so the turn is not offered again by itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn returns_what_was_stopped_when_the_next_run_does_not_start() {
    let directory = tempfile::tempdir().unwrap();
    let (served, mut client) =
        between_runs(directory.path(), Prepares::FailsLate, StopHeard::Saved).await;
    assert_eq!(client.stops().await, "session.interrupted");
    client.says("owner").await;
    client.said().await;
    // It came after the stop, so nothing stopped it.
    served.deliver("three", Some(SESSION));
    std::fs::write(directory.path().join("go"), "").unwrap();
    served.hears("returned:two:owner_stopped").await;
    assert_eq!(served.renewals(1).await, ["not_started"]);
    let failed = client
        .heard(|message| message["requestId"] == "req_send")
        .await;
    assert_eq!(failed.last().unwrap()["kind"], "request.failed");
    client.hears_say("run3:three").await;
    served.end().await;
}

/// The same while the first provider still ends.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn returns_what_was_stopped_while_the_provider_ends() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::ThisSession).await;
    served.deliver("lingers", None);
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:lingers").await;
    served.deliver("two", Some(SESSION));
    let asked = directory.path().join("asked");
    until("the provider is asked to end", async || asked.exists()).await;
    assert_eq!(client.stops().await, "session.interrupted");
    client.says("owner").await;
    client.said().await;
    std::fs::write(directory.path().join("go"), "").unwrap();
    served.hears("returned:two:owner_stopped").await;
    assert_eq!(
        client.hears_say("run2:owner").await,
        ["run1:lingers", "run2:owner"]
    );
    served.end().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keeps_what_the_owner_writes_between_the_two_runs() {
    let directory = tempfile::tempdir().unwrap();
    let (served, mut client) =
        between_runs(directory.path(), Prepares::StartsLate, StopHeard::Saved).await;
    client.says("owner").await;
    client.said().await;
    std::fs::write(directory.path().join("go"), "").unwrap();
    client
        .heard(|message| message["requestId"] == "req_send" && message["kind"] == "session.sent")
        .await;
    // What the owner wrote goes first, as while the provider ends.
    assert_eq!(
        client.hears_say("run2:two").await,
        ["run1:one", "run2:owner", "run2:two"]
    );
    served.end().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn says_in_the_next_run_that_a_stop_between_the_two_was_not_saved() {
    let directory = tempfile::tempdir().unwrap();
    let (served, mut client) =
        between_runs(directory.path(), Prepares::StartsLate, StopHeard::Nothing).await;
    assert_eq!(client.stops().await, "session.interrupted");
    std::fs::write(directory.path().join("go"), "").unwrap();
    let deadline = tokio::time::Instant::now() + STEP;
    while !client.notices().await.contains(&"stop_unsaved".to_owned()) {
        assert!(tokio::time::Instant::now() < deadline);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    served.end().await;
}

/// More than a session's queue holds, so the next run still takes them when more comes.
const KEPT: usize = 80;

/// Turns that come while the next run takes what was kept go behind it: a run that is there already
/// was given them first (pli_f66a2b1c).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn gives_what_was_kept_between_the_two_runs_before_what_comes_as_the_next_takes_it() {
    let directory = tempfile::tempdir().unwrap();
    let files = directory.path();
    let (served, mut client) = between_runs(files, Prepares::TakesLate, StopHeard::Saved).await;
    let words: Vec<String> = (0..KEPT).map(|word| format!("word{word:02}")).collect();
    for word in &words {
        client.says(word).await;
    }
    // Answered after the host has the words.
    client.said().await;
    std::fs::write(files.join("go"), "").unwrap();
    until("the next run takes a turn", async || {
        files.join("taking").exists()
    })
    .await;
    client.says("last").await;
    served.deliver("three", Some(SESSION));
    // Nothing tells of a turn that came too early, so this leaves it the time.
    tokio::time::sleep(Duration::from_millis(300)).await;
    std::fs::write(files.join("take"), "").unwrap();
    let given = || std::fs::read_to_string(files.join("given")).unwrap_or_default();
    until("all of it is given", async || {
        given()
            .lines()
            .filter(|line| line.starts_with("run2:"))
            .count()
            == KEPT + 3
    })
    .await;
    let given = given();
    let of = |ours: fn(&str) -> bool| -> Vec<&str> {
        let next = given.lines().filter_map(|line| line.strip_prefix("run2:"));
        next.filter(|words| ours(words)).collect()
    };
    assert_eq!(
        of(|words| matches!(words, "two" | "three")),
        ["two", "three"]
    );
    let owners: Vec<&str> = words.iter().map(String::as_str).chain(["last"]).collect();
    assert_eq!(of(|words| !matches!(words, "two" | "three")), owners);
    served.end().await;
}

/// The owner's message in the scenes below, by the number the interface asks for it with.
const NUMBERED: &str = "msg_0000000000000000000000a1";

/// The interface sends `owner` with its number, presses Stop when it `stops`, and ends unanswered.
async fn sends_and_ends(mut client: Client, stops: bool) {
    client
        .post(json!({"kind": "session.send", "requestId": "req_send", "sessionId": SESSION, "text": "owner", "messageId": NUMBERED}))
        .await;
    // A page asked for on the same connection is answered after the host has the words.
    client.said().await;
    if stops {
        client.stops().await;
    }
}

/// The interface that comes after asks what became of the message while no run has it yet, and holds
/// the answer once the file `go` let the host go on. The message was given to the agent if it was
/// written, and only then.
async fn learns(served: &Served, directory: &Path, outcome: &str) {
    let mut client = Client::connect(&served.layout).await;
    client
        .post(json!({"kind": "message.check", "requestId": "req_check", "messageId": NUMBERED}))
        .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    std::fs::write(directory.join("go"), "").unwrap();
    let heard = client
        .heard(|message| message["requestId"] == "req_check")
        .await;
    assert_eq!(heard.last().unwrap()["outcome"], outcome);
    // What waited beside it has its outcome too, so nothing is still on its way to the agent.
    until("the turn beside it ends", async || {
        let reports = served.core.reports.lock().unwrap();
        reports.iter().any(|told| told.contains(":two"))
    })
    .await;
    if outcome == "written" {
        client.hears_say("run2:owner").await;
    }
    let said = client.said().await;
    let given = said.iter().filter(|text| text.ends_with(":owner")).count();
    assert_eq!(given, usize::from(outcome == "written"), "{said:?}");
}

/// An interface that ended with a message on its way asks for it by its number when it starts again.
/// The host kept the message for the next run, so it knows of it before any run does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tells_a_new_interface_what_became_of_a_message_kept_between_the_two_runs() {
    for (prepares, stops, outcome) in [
        (Prepares::StartsLate, false, "written"),
        (Prepares::FailsLate, false, "returned"),
        (Prepares::StartsLate, true, "returned"),
    ] {
        let directory = tempfile::tempdir().unwrap();
        let (served, client) = between_runs(directory.path(), prepares, StopHeard::Saved).await;
        sends_and_ends(client, stops).await;
        learns(&served, directory.path(), outcome).await;
        served.end().await;
    }
}

/// The same for a message that came while the first provider still ended.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tells_a_new_interface_what_became_of_a_message_kept_while_the_provider_ends() {
    let directory = tempfile::tempdir().unwrap();
    let served = Served::start(directory.path(), Prepares::ThisSession).await;
    served.deliver("lingers", None);
    let mut client = Client::connect(&served.layout).await;
    client.hears_say("run1:lingers").await;
    served.deliver("two", Some(SESSION));
    let asked = directory.path().join("asked");
    until("the provider is asked to end", async || asked.exists()).await;
    sends_and_ends(client, false).await;
    learns(&served, directory.path(), "written").await;
    served.end().await;
}
