//! The session host end to end over a real socket, with a fake core.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use lervo_session_core::ports::{
    CallSink, ChangeSink, CommandOutcome, ConversationMode, ConversationNotice, Core, CoreCall,
    Decoded, DeliveredTurn, Failure, FailureCode, Launch, ListChange, OwnerMessage, PageAnswerer,
    RoomDelivery, RunningTurns, SentImage, StopHeard, StreamDecoder, TranscriptMark,
    TranscriptPage, TurnOutcome, TurnReport,
};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input, NoticeValue};
use lervo_session_host::login_path::LoginPath;
use lervo_session_host::paths::Layout;
use lervo_session_host::serve::{Begin, ServeError, Start, run, run_following};
use lervo_session_protocol::codec::{MessageCodec, encode};
use lervo_session_protocol::{
    ClientMessage, ConversationItem, HostMessage, SessionStatusMessageStatus,
};
use lervo_session_store::ConversationStore;
use lervo_session_transport::client::{ClientIdentity, hello};
use lervo_session_transport::framed::{FrameReader, FrameWriter, Incoming};
use lervo_session_transport::handshake::HostIdentity;
use lervo_session_transport::token;
use serde_json::{Map, Value, json};
use tokio::io::AsyncWriteExt;
use tokio::net::UnixStream;
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::sync::oneshot;

/// The fake core, with where its host listens for list changes and for the turns it sends.
#[derive(Default)]
struct FakeCore {
    changes: OnceLock<ChangeSink>,
    calls: Arc<OnceLock<CallSink>>,
    /// What tells this core which turns run.
    running: Arc<OnceLock<RunningTurns>>,
    /// Whether this core takes no report, as one that ended.
    deaf: Arc<std::sync::atomic::AtomicBool>,
    /// How often the host reached this core by itself.
    woken: Arc<std::sync::atomic::AtomicUsize>,
}

/// What the hosts told their fake cores about delivered turns, in order:
/// `written:<delivery>:<session>` and `returned:<delivery>:<code>`.
static TOLD: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// The decoders whose read after a `held words` turn goes on; until then the session's actor waits
/// for it, between turns and with nothing asked.
static READS_GO_ON: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// The marks the fake cores' reads of `wks_resume` started after, in order; `None` reads whole.
static RESUMED: std::sync::Mutex<Vec<Option<String>>> = std::sync::Mutex::new(Vec::new());

/// The transcript of `wks_resume` as a core that resumes reads gives it (ADR-0824): a whole read
/// gives two turns and mark `m_first`; a read after `m_first` gives the turn that followed and
/// mark `m_next`; any other mark is lost.
fn resumed_transcript(after: Option<&str>) -> TranscriptPage {
    RESUMED.lock().unwrap().push(after.map(str::to_owned));
    let item = |text: &str, at: u64| Input::Item {
        content: Content::AgentMessage(text.to_owned()),
        created_at_ms: at,
    };
    let (items, mark) = match after {
        None => (vec![item("first", 1), item("second", 2)], "m_first"),
        Some("m_first") => (vec![item("third", 3)], "m_next"),
        Some(_) => {
            return TranscriptPage {
                complete: true,
                after_lost: true,
                ..TranscriptPage::empty()
            };
        }
    };
    let settled = u64::try_from(items.len()).unwrap();
    TranscriptPage {
        items,
        complete: true,
        resume: Some(TranscriptMark {
            after: mark.to_owned(),
            settled,
        }),
        ..TranscriptPage::empty()
    }
}

/// The transcripts that cannot be read: one no core answers for, one whose core is replaced before
/// each page, and one whose text is past the bound of 64 MiB.
fn unread_transcript(workspace_id: &str, offset: u64) -> Option<Result<TranscriptPage, Failure>> {
    let said = |text: String| {
        vec![Input::Item {
            content: Content::AgentMessage(text),
            created_at_ms: 1 + offset,
        }]
    };
    match workspace_id {
        "wks_unanswered" => Some(Err(Failure::new(FailureCode::ApplicationUnavailable))),
        "wks_replacing" => {
            static RUNS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            Some(Ok(TranscriptPage {
                items: said("one more".to_owned()),
                complete: false,
                answered_by: Some(PageAnswerer {
                    run: RUNS.fetch_add(1, std::sync::atomic::Ordering::SeqCst),
                    asked: Vec::new(),
                }),
                ..TranscriptPage::empty()
            }))
        }
        "wks_outsized" => Some(Ok(TranscriptPage {
            items: said("x".repeat(64 * 1024 * 1024 + 1)),
            ..TranscriptPage::empty()
        })),
        _ => None,
    }
}

/// The marks the carry's reads of `ses_carry_earlier` started after, in order; `None` reads whole.
static CARRY_READS: std::sync::Mutex<Vec<Option<String>>> = std::sync::Mutex::new(Vec::new());

/// How many turns the transcript of `ses_carry_earlier` holds: more than its index's first
/// segment, so that segment is sealed.
const CARRIED_TURNS: u64 = 300;

/// The transcript of `wks_carry`: read whole, the turns of `ses_carry_earlier` and mark
/// `m_carry`; read after that mark, nothing more. The later session's own transcript is empty.
fn carry_transcript(session: Option<&str>, after: Option<&str>) -> TranscriptPage {
    let empty = TranscriptPage {
        complete: true,
        ..TranscriptPage::empty()
    };
    if session != Some("ses_carry_earlier") {
        return empty;
    }
    CARRY_READS.lock().unwrap().push(after.map(str::to_owned));
    let items: Vec<Input> = match after {
        None => (0..CARRIED_TURNS)
            .map(|at| Input::Item {
                content: Content::AgentMessage(format!("turn {at}")),
                created_at_ms: at,
            })
            .collect(),
        Some(_) => Vec::new(),
    };
    TranscriptPage {
        resume: Some(TranscriptMark {
            after: "m_carry".to_owned(),
            settled: u64::try_from(items.len()).unwrap(),
        }),
        items,
        ..empty
    }
}

/// The messages of the owner's the fake cores heard, by number, with their words.
static NUMBERED: std::sync::Mutex<Vec<(String, String)>> = std::sync::Mutex::new(Vec::new());

/// The images the decoders that take them got with the owner's words, by session and words.
static IMAGED: std::sync::Mutex<Vec<(String, String, Vec<String>)>> =
    std::sync::Mutex::new(Vec::new());

/// The `room.join` arguments the fake core received: workspace, agent, and instruction.
static JOINS: std::sync::Mutex<Vec<(String, String, String)>> = std::sync::Mutex::new(Vec::new());

/// The running sessions each `room.join` named to the fake core, by workspace.
static RUNNING: std::sync::Mutex<Vec<(String, Vec<String>)>> = std::sync::Mutex::new(Vec::new());

/// The delivery each turn the decoder sent as a delivery carried, so a test can tell it from the
/// owner's typed turn, which carries none.
static DELIVERED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// Whether the fake core answers for no `dlv_out_` delivery.
static OUTAGE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

/// The exits that sessions reported to the fake core, by session.
static EXITS: std::sync::Mutex<Vec<(String, Option<u8>)>> = std::sync::Mutex::new(Vec::new());

/// Whether the owner opened `wks_opened`, which its pending join waits for.
static OPENED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The instruction of a start the fake core answers only once `STARTS_GO_ON` is set.
const HELD_START: &str = "instruction the core holds";

/// Whether the fake core answers the start of `HELD_START`.
static STARTS_GO_ON: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Where the provider of `wks_term` notes that it received SIGTERM.
fn term_marker() -> PathBuf {
    std::env::temp_dir().join(format!("lervo-term-marker-{}", std::process::id()))
}

/// Where the provider of a session the core never answers for, `ses_call_hang` or
/// `ses_call_unread`, keeps what it is given. Each has its own, as their tests run at once.
fn hang_marker(session: &str) -> PathBuf {
    std::env::temp_dir().join(format!("lervo-{session}-given-{}", std::process::id()))
}

/// Where the provider of a `ses_call_force_` session notes its own process and its command's.
fn force_marker(session: &str) -> PathBuf {
    std::env::temp_dir().join(format!("lervo-{session}-{}", std::process::id()))
}

/// The provider of a `ses_call_force_` session: it runs a command that holds its output open and
/// ignores a stop, unless its case says otherwise.
fn force_script(session: &str) -> &'static str {
    let marker = force_marker(session).display().to_string();
    let note = format!("echo $$ > {marker}; ");
    let command = format!("sleep 30 & echo $! >> {marker}; ");
    let script = match session.rsplit('_').next().unwrap_or_default() {
        // It reads nothing, so its input fills.
        "full" => format!("{note}printf 'working\\n'; sleep 30"),
        // It answers its first turn, then reads nothing more, so the next message fills its input.
        "deaf" => format!("{note}read line; printf 'reply:%s\\n' \"$line\"; sleep 30"),
        // It runs nothing beside itself, so its output closes the moment it is ended.
        "bare" => format!("{note}read line; printf 'working\\n'; while read line; do :; done"),
        // It ends a turn as soon as it is asked to stop, and starts the next.
        "obeys" | "idle" => {
            format!("{note}while read line; do printf 'reply:%s\\n' \"$line\"; done")
        }
        // Its command outlives it under another parent, where nothing says whose it is.
        "orphan" | "held" => {
            // The system shows the environment of this program, unlike that of its own.
            let program = std::env::current_exe().unwrap();
            let program = format!("{} --ignored --exact runs_as_a_command", program.display());
            format!(
                "{note}( {program} & echo $! >> {marker} ); LERVO_BACKGROUND=1 {program} & echo $! >> {marker}; read line; printf 'working\\n'; while read line; do :; done"
            )
        }
        // Its command leads a group of its own, as job control makes it. It finishes its turn,
        // then quits by itself, and nothing ties the command to it any more.
        "detaches" => {
            let program = std::env::current_exe().unwrap();
            format!(
                "set -m; {note}{} --ignored --exact runs_as_a_command >/dev/null 2>&1 </dev/null & echo $! >> {marker}; read line; printf 'reply:%s\\n' \"$line\"; sleep 1; exit 0",
                program.display()
            )
        }
        // Neither it nor its command takes SIGTERM, which what it starts inherits.
        "ignores" | "lingers" => format!(
            "trap '' TERM; {note}{command}read line; printf 'working\\n'; while read line; do :; done"
        ),
        // Its commands write nowhere, so its output closes as it ends: one of the agent's, and
        // one that Lervo runs behind it. It ends when asked to. When it quits, it ends after its
        // turn, once both run their program: until then a command is still a copy of the shell,
        // whose environment the system hides, and the host leaves such a one to run and says so.
        "spares" | "quits" => {
            let program = std::env::current_exe().unwrap();
            let program = format!(
                "{} --ignored --exact runs_as_a_command >/dev/null 2>&1 </dev/null",
                program.display()
            );
            let then = if session.ends_with("quits") {
                format!(
                    "for each in $(tail -n +2 {marker}); do while [ \"$(ps -o comm= -p $each)\" = \"$(ps -o comm= -p $$)\" ]; do sleep 0.05; done; done; exit 0"
                )
            } else {
                "while read line; do :; done".to_owned()
            };
            format!(
                "{note}{program} & echo $! >> {marker}; LERVO_BACKGROUND=1 {program} & echo $! >> {marker}; read line; printf 'working\\n'; {then}"
            )
        }
        _ => format!("{note}{command}read line; printf 'working\\n'; while read line; do :; done"),
    };
    Box::leak(script.into_boxed_str())
}

/// The processes a `ses_call_force_` provider noted: itself, then its command.
fn forced_processes(session: &str) -> Vec<u32> {
    let text = std::fs::read_to_string(force_marker(session)).unwrap_or_default();
    text.lines().filter_map(|line| line.parse().ok()).collect()
}

fn lives(process: u32) -> bool {
    let state = std::process::Command::new("/bin/ps")
        .args(["-o", "state=", "-p", &process.to_string()])
        .output()
        .unwrap();
    let state = String::from_utf8_lossy(&state.stdout).trim().to_owned();
    !state.is_empty() && !state.starts_with('Z')
}

/// What each session's end told the fake core, in order: `close:<decoder>` when its decoder
/// closed, then `exit:<session>:<decoder>` for its exit report.
static ENDS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// Answers each line `X` the fake provider prints as `reply:X` with one streamed agent turn.
#[derive(Default)]
struct LineDecoder {
    /// The ID the core knows the decoder by: its session's, so a test can tell decoders apart.
    id: String,
    partial: Vec<u8>,
    /// What tells which turns run, as the core would ask in the middle of a request.
    running: Arc<OnceLock<RunningTurns>>,
    /// When the answer that ends the running turn comes, after its read stopped waiting.
    late_end: Option<tokio::time::Instant>,
    /// Whether the core holds a read after the turn that ended, until `READS_GO_ON` names it.
    holds_read: bool,
}

impl LineDecoder {
    /// Notes whether this decoder's session counts as running while the core handles `what`.
    fn note_running(&self, what: &str) {
        let running = self.running.get().map(|running| running().turns);
        let session = self.id.trim_start_matches("dec_");
        let runs = running.is_some_and(|turns| turns.iter().any(|turn| turn == session));
        TOLD.lock().unwrap().push(format!("asked:{what}:{runs}"));
    }
}

impl StreamDecoder for LineDecoder {
    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        self.note_running(text);
        // The core takes long over this message.
        if text == "slow words" {
            tokio::time::sleep(Duration::from_millis(800)).await;
        }
        let shown = Decoded::Conversation(Input::Item {
            content: Content::UserMessage {
                text: text.to_owned(),
                images: None,
            },
            created_at_ms: 1,
        });
        (format!("{text}\n").into_bytes(), vec![shown])
    }

    /// The core hears the number of the owner's message.
    async fn send_message(
        &mut self,
        text: &str,
        images: &[SentImage],
        message: &OwnerMessage,
    ) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        let waited = now_ms().saturating_sub(message.pressed_at_ms);
        assert!(waited < 60_000, "{waited}");
        let message_id = message.id.as_str();
        if self.id.starts_with("dec_ses_call_msg_seen") {
            let data = images.iter().map(|image| image.data.clone()).collect();
            let got = (self.id.clone(), text.to_owned(), data);
            IMAGED.lock().unwrap().push(got);
        } else if !images.is_empty() {
            return Err(Failure::new(FailureCode::ImagesUnsupported));
        }
        let numbered = (message_id.to_owned(), text.to_owned());
        NUMBERED.lock().unwrap().push(numbered);
        match text {
            "unanswered words" | "words that come back" => {
                Err(Failure::new(FailureCode::ApplicationTimeout))
            }
            // The core never answers for these.
            "pending words" | "words the core keeps" => std::future::pending().await,
            // Longer than a stop may take.
            "slower words" => {
                tokio::time::sleep(Duration::from_millis(3500)).await;
                Ok(self.send(text).await)
            }
            _ => Ok(self.send(text).await),
        }
    }

    /// Only the cores of the tests about the turns they send take a turn back.
    fn takes_returns(&self) -> bool {
        self.id.starts_with("dec_ses_call_") || self.id.starts_with("dec_ses_out_")
    }

    /// Notes whether the session still counts as running once its host says the turn ended.
    fn turn_ended(&mut self) {
        self.note_running(&format!("ended_{}", self.id));
    }

    async fn close(&mut self) -> Option<String> {
        ENDS.lock().unwrap().push(format!("close:{}", self.id));
        Some(self.id.clone())
    }

    /// A delivered turn shows as its sender's message, as the core decodes it.
    async fn send_delivery(&mut self, text: &str, delivery_id: &str) -> DeliveredTurn {
        self.note_running(&format!("run_{delivery_id}"));
        let asked = {
            let mut delivered = DELIVERED.lock().unwrap();
            delivered.push(delivery_id.to_owned());
            delivered.iter().filter(|sent| *sent == delivery_id).count()
        };
        let notice = || {
            Decoded::Conversation(Input::Item {
                content: Content::LervoNotice {
                    code: "core_link_unavailable".to_owned(),
                    parameters: std::collections::BTreeMap::new(),
                },
                created_at_ms: 1,
            })
        };
        // The core refuses these the first time, and answers for none of the others while silent.
        if asked == 1 && matches!(delivery_id, "dlv_silent_1" | "dlv_silent_2") {
            return DeliveredTurn::Refused(vec![notice()]);
        }
        if delivery_id.starts_with("dlv_stuck_")
            || (delivery_id.starts_with("dlv_out_")
                && OUTAGE.load(std::sync::atomic::Ordering::SeqCst))
        {
            return DeliveredTurn::Unanswered(vec![notice()]);
        }
        let shown = Decoded::Conversation(Input::Item {
            content: Content::PeerMessage {
                from: "Elio".to_owned(),
                text: text.to_owned(),
                origin: None,
                from_agent_id: None,
            },
            created_at_ms: 1,
        });
        let mut decoded = vec![shown];
        // The core says that the turn runs from here.
        if ["stop_", "old_", "end_", "force_"]
            .iter()
            .any(|id| delivery_id.starts_with(id))
        {
            decoded.push(Decoded::Status(SessionEvent::TurnStarted));
        }
        DeliveredTurn::Encoded(format!("{text}\n").into_bytes(), decoded)
    }

    async fn late(&mut self) {
        if self.holds_read {
            return;
        }
        match self.late_end {
            Some(at) => tokio::time::sleep_until(at).await,
            None => std::future::pending().await,
        }
    }

    async fn output(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        if bytes.is_empty() && std::mem::take(&mut self.holds_read) {
            let session = self.id.trim_start_matches("dec_");
            TOLD.lock().unwrap().push(format!("holds:read_{session}"));
            while !READS_GO_ON.lock().unwrap().contains(&self.id) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            return Vec::new();
        }
        if bytes.is_empty() {
            let ended = self.late_end.take();
            return ended
                .map(|_| Decoded::Status(SessionEvent::TurnFinished))
                .into_iter()
                .collect();
        }
        // The core does not answer for this session's output.
        let hangs = [
            "dec_ses_call_hang",
            "dec_ses_call_unread",
            "dec_ses_call_force_full",
            "dec_ses_call_force_kill",
        ];
        if hangs.contains(&self.id.as_str()) || self.id == "dec_ses_call_force_orphan" {
            std::future::pending::<()>().await;
        }
        self.partial.extend_from_slice(bytes);
        let mut decoded = Vec::new();
        while let Some(end) = self.partial.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.partial.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line[..end]).into_owned();
            // A provider that cannot start its session ends its first turn as failed, as Claude
            // Code does for a session it cannot resume.
            if let Some(subtype) = line.strip_prefix("fail:") {
                decoded.extend([
                    Decoded::Conversation(Input::Item {
                        content: Content::LervoNotice {
                            code: "provider_turn_failed".to_owned(),
                            parameters: std::collections::BTreeMap::from([(
                                "subtype".to_owned(),
                                NoticeValue::Text(subtype.to_owned()),
                            )]),
                        },
                        created_at_ms: 2,
                    }),
                    Decoded::Status(SessionEvent::TurnFinished),
                ]);
                continue;
            }
            let Some(reply) = line.strip_prefix("reply:") else {
                continue;
            };
            decoded.extend([
                Decoded::Status(SessionEvent::TurnStarted),
                Decoded::Conversation(Input::Start {
                    content: Content::AgentMessage(String::new()),
                    created_at_ms: 2,
                }),
                Decoded::Conversation(Input::Delta(reply.to_owned())),
                Decoded::Conversation(Input::Finish),
                Decoded::Status(SessionEvent::TurnFinished),
            ]);
            // The core reads on only when the test lets it, once the turn ended.
            self.holds_read |= reply == "held words";
            // The answer that ends this turn comes after the read stopped waiting for it.
            if self.id == "dec_ses_call_late_end" && reply == "late_end_1" {
                decoded.pop();
                self.late_end = Some(tokio::time::Instant::now() + Duration::from_millis(300));
            }
            // A turn that mentions Arin sets off a delivery, which joins Arin.
            if reply == "mention-arin" {
                decoded.push(Decoded::Delivery(RoomDelivery {
                    delivery_id: "dlv_1".to_owned(),
                    workspace_id: "wks_room".to_owned(),
                    agent_id: "agt_arin".to_owned(),
                    session_id: None,
                    source_session_id: None,
                    text: "from-elio".to_owned(),
                }));
            }
            // A turn that mentions Tarin sets off a delivery the core refuses to join.
            if reply == "mention-tarin" {
                decoded.push(Decoded::Delivery(RoomDelivery {
                    delivery_id: "dlv_refused".to_owned(),
                    workspace_id: "wks_refused".to_owned(),
                    agent_id: "agt_tarin".to_owned(),
                    session_id: None,
                    source_session_id: Some("ses_refused_lead".to_owned()),
                    text: "to-tarin".to_owned(),
                }));
            }
            // The core offers a delivery again when it cannot tell whether the session host read
            // it: the first turn sets it off, and the second repeats it before a new one.
            if reply == "repeat-first" || reply == "repeat-again" {
                let to_arin = |delivery: &str, text: &str| {
                    Decoded::Delivery(RoomDelivery {
                        delivery_id: delivery.to_owned(),
                        workspace_id: "wks_repeat".to_owned(),
                        agent_id: "agt_arin".to_owned(),
                        session_id: None,
                        source_session_id: None,
                        text: text.to_owned(),
                    })
                };
                decoded.push(to_arin("dlv_repeat", "first"));
                if reply == "repeat-again" {
                    decoded.push(to_arin("dlv_repeat_next", "next"));
                }
            }
            // Arin's first session never answers, so its second delivered turn runs for good
            // and its third waits. `lost-again` offers the second and the third again.
            if let Some(turn) = reply.strip_prefix("lost-") {
                let to_arin = |delivery: &str, text: &str, session: Option<&str>| {
                    Decoded::Delivery(RoomDelivery {
                        delivery_id: delivery.to_owned(),
                        workspace_id: "wks_lost".to_owned(),
                        agent_id: "agt_arin".to_owned(),
                        session_id: session.map(str::to_owned),
                        source_session_id: None,
                        text: text.to_owned(),
                    })
                };
                let silent = Some("ses_lost_arin");
                match turn {
                    "1" => decoded.push(to_arin("dlv_lost_1", "one", None)),
                    "2" => decoded.push(to_arin("dlv_lost_2", "two", silent)),
                    "3" => decoded.push(to_arin("dlv_lost_3", "three", silent)),
                    _ => decoded.extend([
                        to_arin("dlv_lost_2", "two", silent),
                        to_arin("dlv_lost_3", "three", silent),
                    ]),
                }
            }
            // Three deliveries at once, the first of which joins Arin: `out` and `stuck`.
            if reply == "out" || reply == "stuck" || reply == "stuck-again" {
                let room = reply.trim_end_matches("-again");
                decoded.extend(["one", "two", "three"].map(|text| {
                    Decoded::Delivery(RoomDelivery {
                        delivery_id: format!("dlv_{room}_{text}"),
                        workspace_id: format!("wks_{room}"),
                        agent_id: "agt_arin".to_owned(),
                        session_id: (text != "one").then(|| format!("ses_{room}_arin")),
                        source_session_id: None,
                        text: text.to_owned(),
                    })
                }));
            }
            // The core refuses the first and the second delivery the first time; each
            // is then offered again.
            if let Some(turn) = reply.strip_prefix("silent-") {
                let to_arin = |delivery: &str, text: &str, session: Option<&str>| {
                    Decoded::Delivery(RoomDelivery {
                        delivery_id: delivery.to_owned(),
                        workspace_id: "wks_silent".to_owned(),
                        agent_id: "agt_arin".to_owned(),
                        session_id: session.map(str::to_owned),
                        source_session_id: None,
                        text: text.to_owned(),
                    })
                };
                let arin = Some("ses_silent_arin");
                match turn {
                    "1" => decoded.push(to_arin("dlv_silent_1", "one", None)),
                    "1-again" => decoded.push(to_arin("dlv_silent_1", "one", arin)),
                    _ => decoded.extend([
                        to_arin("dlv_silent_2", "two", arin),
                        to_arin("dlv_silent_3", "three", arin),
                    ]),
                }
            }
            // Arin has two sessions in the conversation. The first turn joins it; the second
            // names the session of its newest record, which does not run, while the first does.
            if reply == "twin-first" || reply == "twin-again" {
                let again = reply == "twin-again";
                decoded.push(Decoded::Delivery(RoomDelivery {
                    delivery_id: if again { "dlv_twin_2" } else { "dlv_twin_1" }.to_owned(),
                    workspace_id: "wks_twin".to_owned(),
                    agent_id: "agt_arin".to_owned(),
                    session_id: again.then(|| "ses_twin_idle".to_owned()),
                    source_session_id: None,
                    text: if again { "two" } else { "one" }.to_owned(),
                }));
            }
            // A mention of Haru whose session answers and only then fails a turn.
            if reply == "late-haru" {
                decoded.push(Decoded::Delivery(RoomDelivery {
                    delivery_id: "dlv_late".to_owned(),
                    workspace_id: "wks_late".to_owned(),
                    agent_id: "agt_haru".to_owned(),
                    session_id: None,
                    source_session_id: None,
                    text: "to-haru".to_owned(),
                }));
            }
            // Each mention of Haru, whose session fails at start: `fail-<delivery>`.
            if let Some(delivery) = reply.strip_prefix("fail-") {
                decoded.push(Decoded::Delivery(RoomDelivery {
                    delivery_id: format!("dlv_{delivery}"),
                    workspace_id: "wks_fail".to_owned(),
                    agent_id: "agt_haru".to_owned(),
                    session_id: None,
                    source_session_id: None,
                    text: "to-haru".to_owned(),
                }));
            }
            // The lead started a conversation of its own, which opens from its first turn.
            if reply == "start-own" {
                decoded.push(Decoded::Delivery(RoomDelivery {
                    delivery_id: "dlv_start".to_owned(),
                    workspace_id: "wks_started".to_owned(),
                    agent_id: "agt_elio".to_owned(),
                    session_id: None,
                    source_session_id: None,
                    text: "first-turn".to_owned(),
                }));
            }
            // The lead started a conversation the owner opens while the core prepares its join.
            if reply == "start-opened" {
                decoded.push(Decoded::Delivery(RoomDelivery {
                    delivery_id: "dlv_opened".to_owned(),
                    workspace_id: "wks_opened".to_owned(),
                    agent_id: "agt_elio".to_owned(),
                    session_id: None,
                    source_session_id: None,
                    text: "first-turn".to_owned(),
                }));
            }
        }
        decoded
    }

    /// The core gave these sessions the bytes that stop a turn.
    fn stop_input(&self) -> Option<Vec<u8>> {
        let given = self.id.starts_with("dec_ses_call_");
        given.then(|| b"stop-turn\n".to_vec())
    }

    /// Stops a turn with a line the fake provider answers like any other.
    async fn interrupt(&mut self) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        // A core that cannot stop a turn.
        if self.id == "dec_ses_old_force_kill" {
            return Err(Failure::new(FailureCode::InterruptUnsupported));
        }
        TOLD.lock()
            .unwrap()
            .push(format!("interrupted:{}", self.id));
        Ok((b"stop-turn\n".to_vec(), Vec::new()))
    }
}

impl Core for FakeCore {
    type Decoder = LineDecoder;

    fn decoder(&self, launch: &Launch) -> LineDecoder {
        LineDecoder {
            id: format!("dec_{}", launch.session_id),
            partial: Vec::new(),
            running: Arc::clone(&self.running),
            late_end: None,
            holds_read: false,
        }
    }

    async fn open(
        &self,
        workspace_id: &str,
        _mode: Option<ConversationMode>,
        _: Vec<String>,
    ) -> Result<Launch, Failure> {
        if workspace_id == "wks_switch" {
            let mode = _mode.unwrap_or(ConversationMode::Cli);
            return Ok(Launch {
                session_id: "ses_switch".to_owned(),
                workspace_id: workspace_id.to_owned(),
                mode,
                program: "/bin/sh".to_owned(),
                arguments: vec!["-c".to_owned(), "while read line; do :; done".to_owned()],
                environment: Vec::new(),
                working_directory: std::env::temp_dir(),
                provider: "fake".to_owned(),
                initial_input: None,
                initial_images: Vec::new(),
                environment_remove: Vec::new(),
                transcript: false,
                continues: None,
            });
        }
        if workspace_id == "wks_carry" {
            // A native session that continues `ses_carry_earlier` (ADR-0821).
            return Ok(Launch {
                session_id: "ses_carry_later".to_owned(),
                workspace_id: workspace_id.to_owned(),
                mode: ConversationMode::Native,
                program: "/bin/sh".to_owned(),
                arguments: vec!["-c".to_owned(), "while read line; do :; done".to_owned()],
                environment: Vec::new(),
                working_directory: std::env::temp_dir(),
                provider: "fake".to_owned(),
                initial_input: None,
                initial_images: Vec::new(),
                environment_remove: Vec::new(),
                transcript: true,
                continues: Some("ses_carry_earlier".to_owned()),
            });
        }
        let transcribed = match workspace_id {
            "wks_sync" => Some("ses_sync"),
            "wks_resume" => Some("ses_resume"),
            "wks_unanswered" => Some("ses_unanswered"),
            "wks_replacing" => Some("ses_replacing"),
            "wks_outsized" => Some("ses_outsized"),
            _ => None,
        };
        if let Some(session) = transcribed {
            return Ok(Launch {
                session_id: session.to_owned(),
                workspace_id: workspace_id.to_owned(),
                mode: ConversationMode::Native,
                program: "/bin/sh".to_owned(),
                arguments: vec!["-c".to_owned(), "while read line; do :; done".to_owned()],
                environment: Vec::new(),
                working_directory: std::env::temp_dir(),
                provider: "fake".to_owned(),
                initial_input: None,
                initial_images: Vec::new(),
                environment_remove: Vec::new(),
                transcript: true,
                continues: None,
            });
        }
        if workspace_id == "wks_term" {
            // A provider that runs its own shutdown on SIGTERM, as Claude Code runs SessionEnd.
            let script = format!(
                "trap 'echo term > {}; exit 3' TERM; while :; do sleep 0.1; done",
                term_marker().display()
            );
            return Ok(Launch {
                session_id: "ses_term".to_owned(),
                workspace_id: workspace_id.to_owned(),
                mode: ConversationMode::Native,
                program: "/bin/sh".to_owned(),
                arguments: vec!["-c".to_owned(), script],
                environment: Vec::new(),
                working_directory: std::env::temp_dir(),
                provider: "fake".to_owned(),
                initial_input: None,
                initial_images: Vec::new(),
                environment_remove: Vec::new(),
                transcript: false,
                continues: None,
            });
        }
        // The core found no start waiting, since the join took it: the session starts without
        // input, and the join's own launch then names it.
        if workspace_id == "wks_opened" {
            OPENED.store(true, std::sync::atomic::Ordering::SeqCst);
            return Ok(Launch {
                session_id: "ses_opened".to_owned(),
                workspace_id: workspace_id.to_owned(),
                mode: ConversationMode::Native,
                program: "/bin/sh".to_owned(),
                arguments: vec![
                    "-c".to_owned(),
                    "while read line; do printf 'reply:%s\\n' \"$line\"; done".to_owned(),
                ],
                environment: Vec::new(),
                working_directory: std::env::temp_dir(),
                provider: "fake".to_owned(),
                initial_input: None,
                initial_images: Vec::new(),
                environment_remove: Vec::new(),
                transcript: false,
                continues: None,
            });
        }
        if workspace_id == "wks_missing" {
            return Ok(Launch {
                session_id: "ses_missing_cli".to_owned(),
                workspace_id: workspace_id.to_owned(),
                mode: ConversationMode::Cli,
                program: "lervo-no-such-program".to_owned(),
                arguments: Vec::new(),
                environment: Vec::new(),
                working_directory: std::env::temp_dir(),
                provider: "fake".to_owned(),
                initial_input: None,
                initial_images: Vec::new(),
                environment_remove: Vec::new(),
                transcript: false,
                continues: None,
            });
        }
        let (session_id, mode, script) = match workspace_id {
            "wks_1" => (
                "ses_1",
                ConversationMode::Cli,
                "printf hello-from-cli; sleep 0.3",
            ),
            "wks_native" => (
                "ses_native",
                ConversationMode::Native,
                "while read line; do [ \"$line\" = 'run on' ] || printf 'reply:%s\\n' \"$line\"; done",
            ),
            "wks_room" => (
                "ses_room_lead",
                ConversationMode::Native,
                "while read line; do printf 'reply:%s\\n' \"$line\"; done",
            ),
            "wks_silent" => (
                "ses_silent_lead",
                ConversationMode::Native,
                "while read line; do printf 'reply:%s\\n' \"$line\"; done",
            ),
            "wks_out" => (
                "ses_out_lead",
                ConversationMode::Native,
                "while read line; do printf 'reply:%s\\n' \"$line\"; done",
            ),
            "wks_stuck" => (
                "ses_stuck_lead",
                ConversationMode::Native,
                "while read line; do printf 'reply:%s\\n' \"$line\"; done",
            ),
            "wks_repeat" => (
                "ses_repeat_lead",
                ConversationMode::Native,
                "while read line; do printf 'reply:%s\\n' \"$line\"; done",
            ),
            "wks_twin" => (
                "ses_twin_lead",
                ConversationMode::Native,
                "while read line; do printf 'reply:%s\\n' \"$line\"; done",
            ),
            "wks_lost" => (
                "ses_lost_lead",
                ConversationMode::Native,
                "while read line; do printf 'reply:%s\\n' \"$line\"; done",
            ),
            "wks_late" => (
                "ses_late_lead",
                ConversationMode::Native,
                "while read line; do printf 'reply:%s\\n' \"$line\"; done",
            ),
            "wks_fail" => (
                "ses_fail_lead",
                ConversationMode::Native,
                "while read line; do printf 'reply:%s\\n' \"$line\"; done",
            ),
            "wks_call_msg_left" => (
                "ses_call_msg_left",
                ConversationMode::Native,
                "while read line; do printf 'reply:%s\\n' \"$line\"; done",
            ),
            "wks_refused" => (
                "ses_refused_lead",
                ConversationMode::Native,
                "while read line; do printf 'reply:%s\\n' \"$line\"; done",
            ),
            _ => return Err(Failure::new(FailureCode::WorkspaceStartFailed)),
        };
        Ok(Launch {
            session_id: session_id.to_owned(),
            workspace_id: workspace_id.to_owned(),
            mode,
            program: "/bin/sh".to_owned(),
            arguments: vec!["-c".to_owned(), script.to_owned()],
            environment: Vec::new(),
            working_directory: std::env::temp_dir(),
            provider: "fake".to_owned(),
            // What another command left to send.
            initial_input: (workspace_id == "wks_call_msg_left").then(|| "left words".to_owned()),
            initial_images: Vec::new(),
            environment_remove: Vec::new(),
            transcript: false,
            continues: None,
        })
    }

    /// Joins Arin to `wks_room` with a session of its own that starts from the delivered turn.
    async fn command(
        &self,
        command: &str,
        arguments: Map<String, Value>,
    ) -> Result<CommandOutcome, Failure> {
        let text = |name: &str| {
            arguments
                .get(name)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        let starts = command == "workspace.start" && arguments.contains_key("instruction");
        if command != "room.join" && !starts {
            // The core reports what a command outside this interface changed; here the command
            // itself stands in for the CLI, and gets no answer.
            let change = match command {
                "agent.hire" => Some(ListChange::Agents(Some(text("projectId")))),
                "workspace.retire" => Some(ListChange::Workspaces),
                _ => None,
            };
            if let (Some(change), Some(report)) = (change, self.changes.get()) {
                report(change);
            }
            return Err(Failure::new(FailureCode::ApplicationUnavailable));
        }
        JOINS
            .lock()
            .unwrap()
            .push((text("workspaceId"), text("agentId"), text("instruction")));
        let running: Vec<String> = arguments
            .get("runningSessionIds")
            .and_then(Value::as_array)
            .map(|sessions| {
                sessions
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let twins = {
            let mut joins = RUNNING.lock().unwrap();
            joins.push((text("workspaceId"), running.clone()));
            joins.iter().filter(|join| join.0 == "wks_twin").count()
        };
        // A paused agent cannot join; the core says why.
        if text("agentId") == "agt_tarin" {
            return Err(Failure {
                core_code: Some("mention_target_inactive".to_owned()),
                ..Failure::new(FailureCode::ApplicationFailed)
            });
        }
        if text("instruction") == HELD_START {
            while !STARTS_GO_ON.load(std::sync::atomic::Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        }
        // The owner opens `wks_opened` after its join took the pending start and before the
        // session host starts the join's launch.
        if text("workspaceId") == "wks_opened" {
            while !OPENED.load(std::sync::atomic::Ordering::SeqCst) {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        }
        // A conversation its lead started opens as the workspace's own session.
        let starting = matches!(text("workspaceId").as_str(), "wks_started" | "wks_opened");
        let mut result = Map::new();
        if starting {
            result.insert("lead".to_owned(), Value::Bool(true));
        }
        let session_id = match text("workspaceId").as_str() {
            "wks_started" => "ses_started",
            "wks_opened" => "ses_opened",
            "wks_silent" => "ses_silent_arin",
            "wks_out" => "ses_out_arin",
            "wks_stuck" => "ses_stuck_arin",
            "wks_repeat" => "ses_repeat_arin",
            // Arin's first session there never answers; a join after it starts another.
            "wks_lost" => {
                let joins = JOINS.lock().unwrap();
                if joins.iter().filter(|join| join.0 == "wks_lost").count() == 1 {
                    "ses_lost_arin"
                } else {
                    "ses_lost_arin_2"
                }
            }
            // Arin's working session continues while it runs. Otherwise the join answers the
            // session of Arin's newest record: the working one the first time, another after.
            "wks_twin" if twins == 1 || running.iter().any(|s| s == "ses_twin_working") => {
                "ses_twin_working"
            }
            "wks_twin" => "ses_twin_idle",
            "wks_fail" => "ses_fail_haru",
            "wks_late" => "ses_late_haru",
            "wks_call_rest" => "ses_call_rest",
            "wks_call_once" => "ses_call_once",
            "wks_call_stop" => "ses_call_stop",
            "wks_call_end" => "ses_call_end",
            "wks_old_stop" => "ses_old_stop",
            "wks_call_cut" => "ses_call_cut",
            "wks_call_back" => "ses_call_back",
            "wks_call_full" => "ses_call_full",
            "wks_call_kept" => "ses_call_kept",
            "wks_call_hang" => "ses_call_hang",
            "wks_call_unread" => "ses_call_unread",
            "wks_call_unkept" => "ses_call_unkept",
            "wks_call_slow" => "ses_call_slow",
            "wks_call_late_end" => "ses_call_late_end",
            _ => "ses_room_arin",
        };
        let named = text("workspaceId").replace("wks_", "ses_");
        let force = named.contains("_force_");
        let session_id = if force || named.starts_with("ses_call_msg_") {
            named.as_str()
        } else {
            session_id
        };
        let script = if force {
            force_script(session_id)
        } else if session_id == "ses_call_msg_closed" {
            // Its first turn runs until it is asked to end, and then it reads nothing more.
            "read line; printf 'reply:%s\\n' \"$line\"; exec <&-; exec sleep 30"
        } else if matches!(session_id, "ses_call_stop" | "ses_old_stop") {
            // Its first turn runs until the owner stops it.
            "read line; read stop; while :; do printf 'reply:%s\\n' \"$line\"; read line || exit; done"
        } else if matches!(session_id, "ses_call_hang" | "ses_call_unread") {
            // It streams while it works, and keeps what it is given.
            let script = format!(
                "while read line; do printf '%s\\n' \"$line\" >> {}; printf 'working\\n'; done",
                hang_marker(session_id).display()
            );
            Box::leak(script.into_boxed_str())
        } else if matches!(session_id, "ses_lost_arin" | "ses_call_end") {
            "cat > /dev/null"
        } else if session_id == "ses_fail_haru" {
            // It takes its turn, fails it, and exits, as Claude Code does for a session it
            // cannot resume.
            "read line; printf 'fail:error_during_execution\\n'; exit 1"
        } else if session_id == "ses_late_haru" {
            // It answers its turn, and only its next turn fails before it exits.
            "read line; printf 'reply:%s\\n' \"$line\"; printf 'fail:error_during_execution\\n'; exit 1"
        } else {
            "while read line; do printf 'reply:%s\\n' \"$line\"; done"
        };
        Ok(CommandOutcome {
            result,
            launch: Some(Launch {
                session_id: session_id.to_owned(),
                workspace_id: text("workspaceId"),
                mode: ConversationMode::Native,
                program: "/bin/sh".to_owned(),
                arguments: vec!["-c".to_owned(), script.to_owned()],
                environment: Vec::new(),
                working_directory: std::env::temp_dir(),
                provider: "fake".to_owned(),
                // Without an instruction the agent's earlier session resumes, and this one
                // resumes always.
                initial_input: (arguments.contains_key("instruction")
                    && session_id != "ses_call_msg_resumed")
                    .then(|| text("instruction")),
                initial_images: Vec::new(),
                environment_remove: Vec::new(),
                transcript: false,
                continues: None,
            }),
        })
    }

    fn report_changes(&self, sink: ChangeSink) {
        let _ = self.changes.set(sink);
    }

    fn report_calls(&self, sink: CallSink, running: RunningTurns) {
        let _ = self.running.set(running);
        let _ = self.calls.set(sink);
    }

    fn takes_returns(&self) -> bool {
        true
    }

    /// The core saves the stop unless it is deaf, and never answers for `ses_call_hang` or
    /// `ses_call_unread`.
    async fn owner_stopped(&self, session_id: &str) -> StopHeard {
        TOLD.lock().unwrap().push(format!("stopped:{session_id}"));
        if matches!(session_id, "ses_call_hang" | "ses_call_unread") {
            std::future::pending::<()>().await;
        }
        if self.deaf.load(std::sync::atomic::Ordering::SeqCst) {
            StopHeard::Nothing
        } else {
            StopHeard::Saved
        }
    }

    async fn read_message(&self, message_id: &str) -> Result<String, Failure> {
        match message_id {
            "msg_0123456789abcdef01234567" => Ok("The whole message.".to_owned()),
            _ => Err(Failure::new(FailureCode::ApplicationFailed)),
        }
    }

    fn wake(&self) {
        self.woken.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }

    async fn report_turn(&self, report: &TurnReport) -> bool {
        if self.deaf.load(std::sync::atomic::Ordering::SeqCst) {
            return false;
        }
        // A message goes by the words it carries, so a test can name it.
        let told = |outcome: &str, code: &str| {
            let words = NUMBERED.lock().unwrap();
            let words = words.iter().find(|(id, _)| *id == report.id);
            let name = words.map_or(report.id.as_str(), |(_, words)| words);
            let session = report.session.as_deref().unwrap_or_default();
            let parts = [outcome, name, session, code];
            let named = parts.into_iter().filter(|part| !part.is_empty());
            named.collect::<Vec<_>>().join(":")
        };
        TOLD.lock().unwrap().push(match &report.outcome {
            TurnOutcome::Written => told("written", ""),
            TurnOutcome::Returned(code) => told("returned", code),
            TurnOutcome::Unknown(code) => told("unknown", code),
        });
        true
    }

    async fn session_exited(
        &self,
        session_id: &str,
        exit_code: Option<u8>,
        decoder_id: Option<&str>,
        _background: Option<lervo_session_core::signals::BackgroundCounts>,
    ) {
        let decoder = decoder_id.unwrap_or("none");
        ENDS.lock()
            .unwrap()
            .push(format!("exit:{session_id}:{decoder}"));
        EXITS
            .lock()
            .unwrap()
            .push((session_id.to_owned(), exit_code));
    }

    /// The transcript of `wks_sync`: turns from the CLI conversation, served one item per page.
    async fn transcript(
        &self,
        workspace_id: &str,
        session_id: Option<&str>,
        after: Option<&str>,
        offset: u64,
        _limit: u64,
    ) -> Result<TranscriptPage, Failure> {
        if workspace_id == "wks_resume" {
            return Ok(resumed_transcript(after));
        }
        if workspace_id == "wks_carry" {
            return Ok(carry_transcript(session_id, after));
        }
        if let Some(page) = unread_transcript(workspace_id, offset) {
            return page;
        }
        if workspace_id != "wks_sync" {
            return Ok(TranscriptPage::empty());
        }
        let items = [
            Content::UserMessage {
                text: "from the terminal".to_owned(),
                images: None,
            },
            Content::AgentMessage("answered there".to_owned()),
        ];
        let at = usize::try_from(offset).unwrap();
        Ok(TranscriptPage {
            items: items
                .get(at)
                .map(|content| Input::Item {
                    content: content.clone(),
                    created_at_ms: 1 + offset,
                })
                .into_iter()
                .collect(),
            complete: at + 1 >= items.len(),
            ..TranscriptPage::empty()
        })
    }
}

fn identity() -> HostIdentity {
    HostIdentity {
        host_id: "host_test".to_owned(),
        name: "lervo-session-host".to_owned(),
        version: "0.1.0".to_owned(),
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
        let token = token::read(&layout.token).unwrap();
        let identity = ClientIdentity {
            name: "lervo-ade".to_owned(),
            version: "0.1.0".to_owned(),
        };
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

    async fn send(&mut self, message: Value) {
        let message: ClientMessage = serde_json::from_value(message).unwrap();
        self.writer.control(&message).await.unwrap();
    }

    async fn next(&mut self) -> Incoming {
        tokio::time::timeout(Duration::from_secs(10), self.reader.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap()
    }

    async fn next_message(&mut self) -> HostMessage {
        loop {
            if let Incoming::Control(payload) = self.next().await {
                return self.codec.decode_host(&payload).unwrap();
            }
        }
    }

    /// Collects terminal output until the session reports `ended`.
    async fn until_ended(&mut self) -> String {
        let mut output = Vec::new();
        loop {
            match self.next().await {
                Incoming::Terminal { bytes, .. } => output.extend(bytes),
                Incoming::Control(payload) => {
                    if let HostMessage::SessionStatusMessage(status) =
                        self.codec.decode_host(&payload).unwrap()
                        && status.status == SessionStatusMessageStatus::Ended
                    {
                        return String::from_utf8_lossy(&output).into_owned();
                    }
                }
            }
        }
    }
}

type Serving = tokio::task::JoinHandle<Result<(), ServeError>>;

async fn started(state: PathBuf) -> (Layout, oneshot::Sender<()>, Serving) {
    started_with(state, FakeCore::default()).await
}

async fn started_with(state: PathBuf, core: FakeCore) -> (Layout, oneshot::Sender<()>, Serving) {
    let layout = Layout::at(state);
    let (stop, stopped) = oneshot::channel::<()>();
    let serving = {
        let layout = layout.clone();
        tokio::spawn(async move {
            run(&layout, core, identity(), async {
                let _ = stopped.await;
            })
            .await
        })
    };
    // The socket file appears at bind, a moment before the listener accepts, so readiness is a
    // connection that succeeds.
    for _ in 0..200 {
        if layout.token.exists() && UnixStream::connect(&layout.socket).await.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    (layout, stop, serving)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runs_a_cli_session_and_replays_it_after_reconnecting() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    // The session ran as a native conversation before, whose index keeps what it held.
    let index = layout.indexes.join("ses_1");
    std::fs::create_dir_all(&index).unwrap();
    let mark = index.join("resume.ses_1");
    std::fs::write(&mark, json!({"after": "m1", "kept": 3}).to_string()).unwrap();

    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_1"}))
        .await;
    let HostMessage::SessionOpenedMessage(opened) = client.next_message().await else {
        panic!("expected session.opened")
    };
    assert_eq!(opened.session_id.as_str(), "ses_1");
    client.send(json!({"kind": "session.attach", "requestId": "req_2", "sessionId": "ses_1", "afterSequence": 0})).await;
    assert!(client.until_ended().await.contains("hello-from-cli"));
    // What is said here reaches the transcript alone, so the index no longer tells of all of it.
    let noted: Value = serde_json::from_slice(&std::fs::read(&mark).unwrap()).unwrap();
    assert_eq!(
        noted,
        json!({"after": "m1", "kept": 3, "ranInTerminal": true})
    );

    let mut again = Client::connect(&layout).await;
    again.send(json!({"kind": "session.attach", "requestId": "req_3", "sessionId": "ses_1", "afterSequence": 0})).await;
    let replayed = again.until_ended().await;
    assert!(replayed.contains("hello-from-cli"));

    again.send(json!({"kind": "conversation.range", "requestId": "req_4", "sessionId": "ses_1", "direction": "before", "limit": 50})).await;
    assert!(
        matches!(again.next_message().await, HostMessage::ConversationPageMessage(page) if page.items.is_empty())
    );

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
    assert!(!layout.socket.exists());
    assert!(!layout.token.exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reports_failures_with_protocol_codes() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;

    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_unknown"}))
        .await;
    let HostMessage::RequestFailedMessage(failed) = client.next_message().await else {
        panic!("expected request.failed")
    };
    assert_eq!(
        serde_json::to_value(failed.code).unwrap(),
        json!("workspace_start_failed")
    );

    client.send(json!({"kind": "application.command", "requestId": "req_2", "command": "workspace.start", "arguments": {}})).await;
    let HostMessage::RequestFailedMessage(failed) = client.next_message().await else {
        panic!("expected request.failed")
    };
    assert_eq!(
        serde_json::to_value(failed.code).unwrap(),
        json!("application_unavailable")
    );

    client.send(json!({"kind": "session.attach", "requestId": "req_3", "sessionId": "ses_missing", "afterSequence": 0})).await;
    let HostMessage::RequestFailedMessage(failed) = client.next_message().await else {
        panic!("expected request.failed")
    };
    assert_eq!(
        serde_json::to_value(failed.code).unwrap(),
        json!("session_not_found")
    );

    client
        .send(json!({"kind": "session.open", "requestId": "req_4", "workspaceId": "wks_missing"}))
        .await;
    let HostMessage::RequestFailedMessage(failed) = client.next_message().await else {
        panic!("expected request.failed")
    };
    assert_eq!(
        serde_json::to_value(failed.code).unwrap(),
        json!("provider_cli_unavailable")
    );

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lets_only_one_session_host_run_per_state_directory() {
    let directory = tempfile::tempdir().unwrap();
    let state = directory.path().join("host");
    let (layout, stop, serving) = started(state.clone()).await;
    let second = run(&layout, FakeCore::default(), identity(), async {}).await;
    assert!(matches!(second, Err(ServeError::AlreadyRunning)));
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

/// Serves `layout` with `login_path` until the returned sender fires, once its socket answers.
async fn serving_with(layout: &Layout, login_path: LoginPath) -> (oneshot::Sender<()>, Serving) {
    let (stop, stopped) = oneshot::channel::<()>();
    let serving = {
        let layout = layout.clone();
        tokio::spawn(async move {
            run_following(
                &layout,
                FakeCore::default(),
                identity(),
                Start {
                    following: None,
                    login_path,
                    begin: Begin::Anew,
                },
                async {
                    let _ = stopped.await;
                },
            )
            .await
            .map(drop)
        })
    };
    for _ in 0..200 {
        if layout.token.exists() && UnixStream::connect(&layout.socket).await.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    (stop, serving)
}

/// The mark names the session host that answers: a start that loses the lock leaves it as the
/// running one wrote it, so it neither marks a host with the login `PATH` nor clears one without
/// it (pli_c4f02009).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_session_host_holding_the_lock_marks_whether_it_has_the_login_path() {
    let directory = tempfile::tempdir().unwrap();
    let layout = Layout::at(directory.path().join("host"));
    let mark = layout.without_login_path.clone();

    let (stop, serving) = serving_with(&layout, LoginPath::Missing).await;
    assert!(mark.exists(), "started without the login PATH");
    let losing = run_following(
        &layout,
        FakeCore::default(),
        identity(),
        Start {
            following: None,
            login_path: LoginPath::Given,
            begin: Begin::Anew,
        },
        async {},
    )
    .await;
    assert!(matches!(losing, Err(ServeError::AlreadyRunning)));
    assert!(
        mark.exists(),
        "a start that lost the lock keeps the running one's mark"
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();

    let (stop, serving) = serving_with(&layout, LoginPath::Given).await;
    assert!(!mark.exists(), "started with it");
    let losing = run_following(
        &layout,
        FakeCore::default(),
        identity(),
        Start {
            following: None,
            login_path: LoginPath::Missing,
            begin: Begin::Anew,
        },
        async {},
    )
    .await;
    assert!(matches!(losing, Err(ServeError::AlreadyRunning)));
    assert!(!mark.exists(), "a start that lost the lock marks nothing");
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

/// Whether `item` is the `turn_ended` mark where a turn ended (pli_f6518b82), which shows nothing.
fn turn_ended(item: &ConversationItem) -> bool {
    matches!(item, ConversationItem::LervoNoticeItem(notice) if notice.code.as_str() == "turn_ended")
}

/// What each item says, without the `turn_ended` marks, which show nothing and which
/// `runs_a_native_session_and_pages_its_stored_conversation` checks.
fn texts(items: &[ConversationItem]) -> Vec<String> {
    items
        .iter()
        .filter(|item| !turn_ended(item))
        .map(|item| match item {
            ConversationItem::UserMessageItem(item) => format!("user:{}", *item.text),
            ConversationItem::AgentMessageItem(item) => format!("agent:{}", *item.text),
            ConversationItem::PeerMessageItem(item) => {
                format!("peer:{}:{}", *item.from, *item.text)
            }
            other => format!("other:{other:?}"),
        })
        .collect()
}

/// The code of the `request.failed` that answers `request`, skipping other messages.
async fn failure_for(client: &mut Client, request: &str) -> Value {
    loop {
        if let HostMessage::RequestFailedMessage(failed) = client.next_message().await
            && failed.request_id.as_str() == request
        {
            return serde_json::to_value(failed.code).unwrap();
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refuses_an_empty_message_and_images_a_decoder_cannot_carry() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_native"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_native", "text": ""}))
        .await;
    assert_eq!(
        failure_for(&mut client, "req_2").await,
        json!("message_empty")
    );
    client
        .send(json!({
            "kind": "session.send",
            "requestId": "req_3",
            "sessionId": "ses_native",
            "text": "See this",
            "images": [{"mediaType": "image/png", "data": "iVBORw0KGgo="}],
        }))
        .await;
    assert_eq!(
        failure_for(&mut client, "req_3").await,
        json!("images_unsupported")
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn runs_a_native_session_and_pages_its_stored_conversation() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_native"}))
        .await;
    let HostMessage::SessionOpenedMessage(opened) = client.next_message().await else {
        panic!("expected session.opened")
    };
    assert_eq!(
        opened.conversation_mode,
        lervo_session_protocol::ConversationMode::Native
    );
    client
        .send(json!({"kind": "session.attach", "requestId": "req_2", "sessionId": "ses_native", "afterSequence": 0}))
        .await;
    client
        .send(json!({"kind": "session.send", "requestId": "req_3", "sessionId": "ses_native", "text": "hi"}))
        .await;

    let (mut deltas, mut completed, mut statuses) = (String::new(), Vec::new(), Vec::new());
    let mut sent = None;
    let mut newest = 0;
    while completed.len() < 2 || statuses.last() != Some(&SessionStatusMessageStatus::Idle) {
        match client.next_message().await {
            HostMessage::SessionSentMessage(acknowledged) => sent = Some(acknowledged),
            HostMessage::ConversationDeltaMessage(delta) => {
                newest = delta.sequence.0.get();
                deltas.push_str(&delta.append);
            }
            HostMessage::ConversationAppendedMessage(appended) => {
                newest = appended.sequence.0.get();
                completed.extend(
                    appended
                        .items
                        .into_iter()
                        .filter(|item| !format!("{item:?}").contains("Streaming")),
                );
            }
            HostMessage::SessionStatusMessage(status) => {
                newest = status.sequence.0.get();
                statuses.push(status.status);
            }
            other => panic!("unexpected {other:?}"),
        }
    }
    // The text reached the provider, so the request is answered rather than left to time out.
    let sent = sent.expect("session.sent answers session.send");
    assert_eq!(sent.request_id.as_str(), "req_3");
    assert_eq!(sent.session_id.as_str(), "ses_native");
    assert_eq!(deltas, "hi");
    assert_eq!(texts(&completed), ["user:hi", "agent:hi"]);
    assert!(statuses.contains(&SessionStatusMessageStatus::Working));

    let mut again = Client::connect(&layout).await;
    again
        .send(json!({"kind": "conversation.range", "requestId": "req_4", "sessionId": "ses_native", "direction": "before", "limit": 50}))
        .await;
    let HostMessage::ConversationPageMessage(page) = again.next_message().await else {
        panic!("expected conversation.page")
    };
    assert_eq!(texts(&page.items), ["user:hi", "agent:hi"]);
    // The stored turn ends with the mark where the agent stopped, after its last item.
    assert!(
        page.items.last().is_some_and(turn_ended),
        "{:?}",
        page.items.last()
    );
    assert!(!page.has_earlier && !page.has_later);
    // A running session's page is live, never marked stored.
    assert_eq!(page.stored, None);
    // An older client ends its connection on a field it does not know, so without its ask the page
    // carries none.
    let unasked = serde_json::to_value(&page).unwrap();
    assert!(unasked.get("throughSequence").is_none(), "{unasked}");
    again
        .send(json!({"kind": "conversation.range", "requestId": "req_asks", "sessionId": "ses_native", "direction": "before", "limit": 50, "withSequence": true}))
        .await;
    let HostMessage::ConversationPageMessage(asked) = again.next_message().await else {
        panic!("expected conversation.page")
    };
    // It names the newest change it holds, so a client skips the ones it received and keeps later ones.
    assert_eq!(asked.through_sequence, Some(newest));
    assert!(layout.indexes.join("ses_native").exists());

    again
        .send(json!({"kind": "conversation.range", "requestId": "req_5", "sessionId": "ses_native", "direction": "after", "anchorItemId": "i99", "limit": 50}))
        .await;
    let HostMessage::RequestFailedMessage(failed) = again.next_message().await else {
        panic!("expected request.failed")
    };
    assert_eq!(
        serde_json::to_value(failed.code).unwrap(),
        json!("range_invalid")
    );

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn answers_a_stopped_sessions_ranges_from_the_index_it_left() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut store = ConversationStore::open(layout.indexes.join("ses_stopped"), 0).unwrap();
    for (position, text) in ["first", "second", "third"].into_iter().enumerate() {
        let item: ConversationItem = serde_json::from_value(json!({
            "kind": "agent_message",
            "itemId": format!("i{position}"),
            "createdAtMs": position,
            "state": "complete",
            "text": text,
        }))
        .unwrap();
        store.append(&encode(&item).unwrap()).unwrap();
    }
    drop(store);

    // The conversation shows its newest page before its session starts.
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "conversation.range", "requestId": "req_1", "sessionId": "ses_stopped", "direction": "before", "limit": 2}))
        .await;
    let HostMessage::ConversationPageMessage(page) = client.next_message().await else {
        panic!("expected conversation.page")
    };
    assert_eq!(texts(&page.items), ["agent:second", "agent:third"]);
    assert!(page.has_earlier && !page.has_later);
    assert_eq!(page.stored, Some(true));
    client
        .send(json!({"kind": "conversation.range", "requestId": "req_2", "sessionId": "ses_stopped", "direction": "before", "anchorItemId": "i1", "limit": 2}))
        .await;
    let HostMessage::ConversationPageMessage(earlier) = client.next_message().await else {
        panic!("expected conversation.page")
    };
    assert_eq!(texts(&earlier.items), ["agent:first"]);

    // An index never brought to its transcript answers no client that asks for a synced one: the
    // session's start would put rows between those of this page (pli_064d5f30).
    let synced = json!({"kind": "conversation.range", "requestId": "req_synced", "sessionId": "ses_stopped", "direction": "before", "limit": 2, "synced": true});
    client.send(synced.clone()).await;
    let HostMessage::RequestFailedMessage(failed) = client.next_message().await else {
        panic!("expected request.failed")
    };
    assert_eq!(
        serde_json::to_value(failed.code).unwrap(),
        json!("session_not_found")
    );
    let mark = layout
        .indexes
        .join("ses_stopped")
        .join("resume.ses_stopped");
    std::fs::write(mark, json!({"after": "m1", "kept": 3}).to_string()).unwrap();
    // Nor does one whose turn was still running when its session host went away: the agent may have
    // said more, which would come under the rows of this page (pli_209cd61e).
    client.send(synced.clone()).await;
    let HostMessage::RequestFailedMessage(failed) = client.next_message().await else {
        panic!("expected request.failed")
    };
    assert_eq!(
        serde_json::to_value(failed.code).unwrap(),
        json!("session_not_found")
    );
    let ended: ConversationItem = serde_json::from_value(json!({
        "kind": "lervo_notice",
        "itemId": "i3",
        "createdAtMs": 3,
        "state": "complete",
        "code": "turn_ended",
        "parameters": {},
    }))
    .unwrap();
    let mut store = ConversationStore::open(layout.indexes.join("ses_stopped"), 0).unwrap();
    store.append(&encode(&ended).unwrap()).unwrap();
    drop(store);
    client.send(synced).await;
    let HostMessage::ConversationPageMessage(page) = client.next_message().await else {
        panic!("expected conversation.page")
    };
    assert_eq!(page.items.len(), 2);
    assert_eq!(texts(&page.items)[0], "agent:third");

    // A session that left no index answers as before, and reading creates none.
    client
        .send(json!({"kind": "conversation.range", "requestId": "req_3", "sessionId": "ses_never", "direction": "before", "limit": 2}))
        .await;
    let HostMessage::RequestFailedMessage(failed) = client.next_message().await else {
        panic!("expected request.failed")
    };
    assert_eq!(
        serde_json::to_value(failed.code).unwrap(),
        json!("session_not_found")
    );
    assert!(!layout.indexes.join("ses_never").exists());

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stops_a_native_turn_and_refuses_in_the_cli_conversation() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_native"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    client
        .send(json!({"kind": "session.attach", "requestId": "req_2", "sessionId": "ses_native", "afterSequence": 0}))
        .await;
    client
        .send(json!({"kind": "session.send", "requestId": "req_run", "sessionId": "ses_native", "text": "run on"}))
        .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_3", "sessionId": "ses_native"}))
        .await;
    // The decoder's bytes reach the provider, which answers them, and the request is answered.
    let (mut interrupted, mut replies) = (None, String::new());
    while interrupted.is_none() || !replies.contains("stop-turn") {
        match client.next_message().await {
            HostMessage::SessionInterruptedMessage(answer) => interrupted = Some(answer),
            HostMessage::ConversationDeltaMessage(delta) => replies.push_str(&delta.append),
            HostMessage::ConversationAppendedMessage(_)
            | HostMessage::SessionSentMessage(_)
            | HostMessage::SessionStatusMessage(_) => {}
            other => panic!("unexpected {other:?}"),
        }
    }
    let interrupted = interrupted.unwrap();
    assert_eq!(interrupted.request_id.as_str(), "req_3");
    assert_eq!(interrupted.session_id.as_str(), "ses_native");

    // The CLI conversation stops a turn in its terminal, so the request is refused by name.
    let mut cli = Client::connect(&layout).await;
    cli.send(json!({"kind": "session.open", "requestId": "req_4", "workspaceId": "wks_switch"}))
        .await;
    let HostMessage::SessionOpenedMessage(opened) = cli.next_message().await else {
        panic!("expected session.opened")
    };
    cli.send(json!({"kind": "session.interrupt", "requestId": "req_5", "sessionId": opened.session_id.as_str()}))
        .await;
    let HostMessage::RequestFailedMessage(failed) = cli.next_message().await else {
        panic!("expected request.failed")
    };
    assert_eq!(failed.request_id.as_str(), "req_5");
    assert_eq!(
        serde_json::to_value(failed.code).unwrap(),
        json!("interrupt_unsupported")
    );

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reports_every_session_status_to_a_watching_connection_without_output() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut watcher = Client::connect(&layout).await;
    watcher.send(json!({"kind": "sessions.watch"})).await;

    let mut opener = Client::connect(&layout).await;
    opener
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_1"}))
        .await;
    assert!(matches!(
        opener.next_message().await,
        HostMessage::SessionOpenedMessage(_)
    ));

    let mut statuses = Vec::new();
    while statuses.last() != Some(&SessionStatusMessageStatus::Ended) {
        match watcher.next().await {
            Incoming::Control(payload) => match watcher.codec.decode_host(&payload).unwrap() {
                HostMessage::SessionStatusMessage(status) => {
                    assert_eq!(status.session_id.as_str(), "ses_1");
                    statuses.push(status.status);
                }
                other => panic!("unexpected {other:?}"),
            },
            Incoming::Terminal { .. } => panic!("a watching connection received output"),
        }
    }
    assert_eq!(statuses.first(), Some(&SessionStatusMessageStatus::Idle));

    let mut late = Client::connect(&layout).await;
    late.send(json!({"kind": "sessions.watch"})).await;
    let HostMessage::SessionStatusMessage(snapshot) = late.next_message().await else {
        panic!("expected the current status")
    };
    assert_eq!(snapshot.status, SessionStatusMessageStatus::Ended);

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tells_watching_connections_which_list_changed_outside_the_interface() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut watcher = Client::connect(&layout).await;
    watcher.send(json!({"kind": "sessions.watch"})).await;
    let mut other = Client::connect(&layout).await;

    for (request, command, arguments) in [
        (
            "req_1",
            "agent.hire",
            json!({"projectId": "prj_1", "role": "engineer"}),
        ),
        ("req_2", "workspace.retire", json!({"workspaceId": "wks_1"})),
    ] {
        other
            .send(json!({
                "kind": "application.command",
                "requestId": request,
                "command": command,
                "arguments": arguments,
            }))
            .await;
        // Only the watching connection hears of the change; the other gets its own answer.
        assert!(matches!(
            other.next_message().await,
            HostMessage::RequestFailedMessage(_)
        ));
    }
    let mut seen = Vec::new();
    for _ in 0..2 {
        let HostMessage::NoticeMessage(notice) = watcher.next_message().await else {
            panic!("expected a notice")
        };
        assert_eq!(notice.code.as_str(), "lists_changed");
        seen.push(serde_json::to_value(&notice.parameters).unwrap());
    }
    assert_eq!(
        seen,
        [
            json!({"list": "agents", "projectId": "prj_1"}),
            json!({"list": "workspaces"}),
        ]
    );

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reuses_a_running_session_and_switches_its_mode_by_restarting_it() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    let open = |request: &str, mode: Option<&str>| {
        let mut message =
            json!({"kind": "session.open", "requestId": request, "workspaceId": "wks_switch"});
        if let Some(mode) = mode {
            message["conversationMode"] = json!(mode);
        }
        message
    };
    client.send(open("req_1", None)).await;
    let HostMessage::SessionOpenedMessage(first) = client.next_message().await else {
        panic!("expected session.opened")
    };
    client.send(open("req_2", Some("cli"))).await;
    let HostMessage::SessionOpenedMessage(again) = client.next_message().await else {
        panic!("expected session.opened")
    };
    assert_eq!(
        (again.session_id.as_str(), again.channel),
        (first.session_id.as_str(), first.channel)
    );

    client.send(open("req_3", Some("native"))).await;
    let HostMessage::SessionOpenedMessage(switched) = client.next_message().await else {
        panic!("expected session.opened")
    };
    assert_eq!(
        switched.conversation_mode,
        lervo_session_protocol::ConversationMode::Native
    );
    assert_eq!(switched.session_id.as_str(), "ses_switch");
    assert_ne!(switched.channel, first.channel);

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shows_turns_from_the_provider_transcript_in_the_native_conversation() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_sync"}))
        .await;
    assert!(matches!(
        client.next_message().await,
        HostMessage::SessionOpenedMessage(_)
    ));
    assert_eq!(
        conversation_texts(&mut client, "req_2", "ses_sync").await,
        ["from the terminal", "answered there"]
    );

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn records_why_a_native_conversation_opened_without_its_transcript() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    let unread = [
        ("wks_unanswered", "ses_unanswered", "transcript_unreadable"),
        ("wks_replacing", "ses_replacing", "transcript_core_changed"),
        ("wks_outsized", "ses_outsized", "transcript_too_large"),
    ];
    for (workspace, session, _) in unread {
        client
            .send(json!({"kind": "session.open", "requestId": session, "workspaceId": workspace}))
            .await;
        assert!(matches!(
            client.next_message().await,
            HostMessage::SessionOpenedMessage(_)
        ));
    }
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();

    // The writer thread appends in the background.
    let mut recorded = Vec::new();
    for _ in 0..500 {
        recorded = std::fs::read_to_string(&layout.diagnostics)
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter(|entry| entry["event"] == "session.transcript_unread")
            .map(|entry| (entry["session"].clone(), entry["reason"].clone()))
            .collect();
        if recorded.len() >= unread.len() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(
        recorded,
        unread.map(|(_, session, reason)| (json!(session), json!(reason)))
    );
}

/// The texts of the conversation of `session` the session host gives, oldest first.
async fn conversation_texts(client: &mut Client, request: &str, session: &str) -> Vec<String> {
    client.send(json!({"kind": "conversation.range", "requestId": request, "sessionId": session, "direction": "before", "limit": 50})).await;
    let HostMessage::ConversationPageMessage(page) = client.next_message().await else {
        panic!("expected conversation.page")
    };
    page.items
        .iter()
        .map(|item| {
            serde_json::to_value(item).unwrap()["text"]
                .as_str()
                .unwrap_or_default()
                .to_owned()
        })
        .collect()
}

#[tokio::test]
async fn reads_a_native_transcript_after_its_mark_and_whole_once_the_mark_is_lost() {
    // ADR-0824: each open after the first reads only past the mark the last read kept, and a
    // lost mark reads the transcript whole again, so the index matches it.
    let directory = tempfile::tempdir().unwrap();
    let mut seen = Vec::new();
    for (round, after, texts) in [
        (1, None, &["first", "second"][..]),
        (2, Some("m_first"), &["first", "second", "third"][..]),
        (3, Some("m_next"), &["first", "second"][..]),
    ] {
        let (layout, stop, serving) = started(directory.path().join("host")).await;
        let mut client = Client::connect(&layout).await;
        client
            .send(
                json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_resume"}),
            )
            .await;
        assert!(matches!(
            client.next_message().await,
            HostMessage::SessionOpenedMessage(_)
        ));
        assert_eq!(
            conversation_texts(&mut client, "req_2", "ses_resume").await,
            texts,
            "round {round}"
        );
        seen.push(after.map(str::to_owned));
        if after == Some("m_next") {
            // The lost mark's read starts again whole.
            seen.push(None);
        }
        assert_eq!(*RESUMED.lock().unwrap(), seen, "round {round}");
        stop.send(()).unwrap();
        serving.await.unwrap().unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn carries_an_earlier_index_read_whole_so_damage_before_its_mark_heals() {
    // A carry makes the earlier index the later session's carried items, which no open of the
    // later session reads again, so the carry reads the earlier transcript whole even when the
    // earlier index has a mark, and a segment damaged before that mark is rebuilt first.
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let earlier = layout.indexes.join("ses_carry_earlier");
    let mut store = ConversationStore::open(&earlier, 0).unwrap();
    for at in 0..CARRIED_TURNS {
        let item: ConversationItem = serde_json::from_value(json!({
            "kind": "agent_message",
            "itemId": format!("i{at}"),
            "createdAtMs": at,
            "state": "complete",
            "text": format!("turn {at}"),
        }))
        .unwrap();
        store.append(&encode(&item).unwrap()).unwrap();
    }
    drop(store);
    let mark = json!({"after": "m_carry", "kept": CARRIED_TURNS}).to_string();
    std::fs::write(earlier.join("resume.ses_carry_earlier"), mark).unwrap();
    let segment = earlier.join("0000000000000000.seg");
    let length = std::fs::metadata(&segment).unwrap().len();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&segment)
        .unwrap()
        .set_len(length - 3)
        .unwrap();

    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_carry"}))
        .await;
    assert!(matches!(
        client.next_message().await,
        HostMessage::SessionOpenedMessage(_)
    ));
    client
        .send(json!({"kind": "conversation.range", "requestId": "req_2", "sessionId": "ses_carry_later", "direction": "after", "limit": 2}))
        .await;
    let HostMessage::ConversationPageMessage(page) = client.next_message().await else {
        panic!("expected conversation.page")
    };
    assert_eq!(texts(&page.items), ["agent:turn 0", "agent:turn 1"]);
    assert_eq!(*CARRY_READS.lock().unwrap(), [None]);

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keeps_a_diagnostics_log_of_codes_without_bodies() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;

    // A connection that breaks the handshake, and a request that fails.
    let mut broken = UnixStream::connect(&layout.socket).await.unwrap();
    broken.write_all(b"not a frame\n").await.unwrap();
    drop(broken);
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.attach", "requestId": "req_1", "sessionId": "ses_secret_text", "afterSequence": 0}))
        .await;
    let HostMessage::RequestFailedMessage(_) = client.next_message().await else {
        panic!("expected request.failed")
    };
    drop(client);

    // The writer thread appends in the background, so wait for every entry this test checks,
    // not only the connection ends: on a slow runner they can show first.
    let mut log = String::new();
    for _ in 0..500 {
        log = std::fs::read_to_string(&layout.diagnostics).unwrap_or_default();
        if log.matches("connection.ended").count() >= 2 && log.contains("session_not_found") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let entries: Vec<Value> = log
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let events: Vec<&str> = entries
        .iter()
        .map(|entry| entry["event"].as_str().unwrap())
        .collect();
    assert_eq!(events.first(), Some(&"host.started"));
    assert!(
        entries.iter().any(|entry| entry["event"] == "request.failed"
            && entry["code"] == "session_not_found"),
        "{log}"
    );
    let ended: Vec<&Value> = entries
        .iter()
        .filter(|entry| entry["event"] == "connection.ended")
        .collect();
    assert_eq!(ended.len(), 2, "{log}");
    assert!(ended.iter().any(|entry| entry["code"] != "closed"));
    // Requests' contents never reach the log.
    assert!(!log.contains("ses_secret_text") && !log.contains("not a frame"));

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stops_a_provider_with_sigterm_and_reports_its_exit() {
    let _ = std::fs::remove_file(term_marker());
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_term"}))
        .await;
    assert!(matches!(
        client.next_message().await,
        HostMessage::SessionOpenedMessage(_)
    ));
    // Let the shell install its trap before it is asked to end.
    tokio::time::sleep(Duration::from_millis(300)).await;
    client
        .send(json!({"kind": "session.stop", "requestId": "req_2", "sessionId": "ses_term"}))
        .await;
    let reported = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let found = EXITS
                .lock()
                .unwrap()
                .iter()
                .find(|(session, _)| session == "ses_term")
                .cloned();
            if let Some(found) = found {
                return found;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the session reports its exit");
    // SIGTERM reached the provider, which ran its shutdown and chose its exit code.
    assert_eq!(reported, ("ses_term".to_owned(), Some(3)));
    // The session's decoder closed before the exit was reported, and the report names it.
    let ended: Vec<String> = ENDS
        .lock()
        .unwrap()
        .iter()
        .filter(|end| end.contains("ses_term"))
        .cloned()
        .collect();
    assert_eq!(ended, ["close:dec_ses_term", "exit:ses_term:dec_ses_term"]);
    assert_eq!(
        std::fs::read_to_string(term_marker()).unwrap().trim(),
        "term"
    );
    let _ = std::fs::remove_file(term_marker());

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tells_the_mentioning_conversation_when_the_mentioned_agent_cannot_join() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_refused"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_refused_lead", "text": "mention-tarin"}))
        .await;

    // The mention's own conversation shows the core's reason as a room line.
    let mut line = None;
    for _ in 0..100 {
        client
            .send(json!({"kind": "conversation.range", "requestId": "req_3", "sessionId": "ses_refused_lead", "direction": "before", "limit": 50}))
            .await;
        loop {
            match client.next_message().await {
                HostMessage::ConversationPageMessage(page) => {
                    line = serde_json::to_value(&page.items)
                        .unwrap()
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|item| item["code"] == "room_delivery_failed")
                        .cloned();
                    break;
                }
                HostMessage::RequestFailedMessage(_) => break,
                _ => {}
            }
        }
        if line.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let line = line.expect("a room_delivery_failed line");
    assert_eq!(line["kind"], "lervo_notice");
    assert_eq!(line["parameters"]["code"], "mention_target_inactive");
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn joins_a_mentioned_agent_and_gives_it_the_delivered_turn() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_room"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_room_lead", "text": "mention-arin"}))
        .await;

    // Arin joins with its own session, which starts from the delivered turn and answers it.
    let mut arin = Vec::new();
    for _ in 0..100 {
        client
            .send(json!({"kind": "conversation.range", "requestId": "req_3", "sessionId": "ses_room_arin", "direction": "before", "limit": 50}))
            .await;
        loop {
            match client.next_message().await {
                HostMessage::ConversationPageMessage(page) => {
                    arin = texts(&page.items);
                    break;
                }
                HostMessage::RequestFailedMessage(_) => break,
                _ => {}
            }
        }
        if arin.len() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(arin, ["peer:Elio:from-elio", "agent:from-elio"]);
    // Tests run side by side, so this one reads only its own conversation's joins.
    let joins: Vec<_> = JOINS
        .lock()
        .unwrap()
        .iter()
        .filter(|join| join.0 == "wks_room")
        .cloned()
        .collect();
    assert_eq!(
        joins,
        [(
            "wks_room".to_owned(),
            "agt_arin".to_owned(),
            "from-elio".to_owned()
        )]
    );

    // The interface reopening Arin joins it beside the lead, never as the workspace's session.
    client
        .send(json!({"kind": "application.command", "requestId": "req_5", "command": "room.join", "arguments": {"workspaceId": "wks_room", "agentId": "agt_arin"}}))
        .await;
    loop {
        if let HostMessage::SessionOpenedMessage(opened) = client.next_message().await {
            assert_eq!(opened.session_id.as_str(), "ses_room_arin");
            break;
        }
    }

    // The workspace's session stays the lead's.
    client
        .send(json!({"kind": "session.open", "requestId": "req_4", "workspaceId": "wks_room"}))
        .await;
    loop {
        if let HostMessage::SessionOpenedMessage(opened) = client.next_message().await {
            assert_eq!(opened.session_id.as_str(), "ses_room_lead");
            break;
        }
    }

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn gives_an_agent_a_delivery_once_when_the_core_offers_it_again() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_repeat"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    // The second turn repeats the first turn's delivery, then sets off a new one. The worker
    // performs deliveries in order, so the new one arriving shows the repeat was handled.
    for (request, text) in [("req_2", "repeat-first"), ("req_3", "repeat-again")] {
        client
            .send(json!({"kind": "session.send", "requestId": request, "sessionId": "ses_repeat_lead", "text": text}))
            .await;
    }
    let mut arin = Vec::new();
    for _ in 0..100 {
        client
            .send(json!({"kind": "conversation.range", "requestId": "req_4", "sessionId": "ses_repeat_arin", "direction": "before", "limit": 50}))
            .await;
        loop {
            match client.next_message().await {
                HostMessage::ConversationPageMessage(page) => {
                    arin = texts(&page.items);
                    break;
                }
                HostMessage::RequestFailedMessage(_) => break,
                _ => {}
            }
        }
        if arin.len() >= 4 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // Arin answers each delivered turn once; the fake provider may answer after both arrived.
    arin.sort();
    assert_eq!(
        arin,
        [
            "agent:first",
            "agent:next",
            "peer:Elio:first",
            "peer:Elio:next"
        ]
    );
    let joined: Vec<_> = JOINS
        .lock()
        .unwrap()
        .iter()
        .filter(|join| join.0 == "wks_repeat")
        .map(|join| join.2.clone())
        .collect();
    assert_eq!(joined, ["first", "next"]);
    let sent = DELIVERED
        .lock()
        .unwrap()
        .iter()
        .filter(|delivery| delivery.as_str() == "dlv_repeat")
        .count();
    assert_eq!(sent, 1);

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

/// The texts of a session's conversation, or none while the session does not exist.
async fn conversation_of(client: &mut Client, session: &str) -> Vec<String> {
    client
        .send(json!({"kind": "conversation.range", "requestId": "req_range", "sessionId": session, "direction": "before", "limit": 50}))
        .await;
    loop {
        match client.next_message().await {
            HostMessage::ConversationPageMessage(page) => return texts(&page.items),
            HostMessage::RequestFailedMessage(_) => return Vec::new(),
            _ => {}
        }
    }
}

/// Waits until the session's conversation holds `count` items, and answers them.
async fn conversation_with(client: &mut Client, session: &str, count: usize) -> Vec<String> {
    let mut found = Vec::new();
    for _ in 0..100 {
        found = conversation_of(client, session).await;
        if found.len() >= count {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    found
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn gives_a_delivery_again_when_its_session_ended_before_writing_it() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_lost"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    let lead_says = |text: &'static str| json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_lost_lead", "text": text});
    // Arin's session starts from the first delivery and writes the second, which never ends.
    client.send(lead_says("lost-1")).await;
    assert_eq!(
        conversation_with(&mut client, "ses_lost_arin", 1).await,
        ["peer:Elio:one"]
    );
    client.send(lead_says("lost-2")).await;
    assert_eq!(
        conversation_with(&mut client, "ses_lost_arin", 2).await,
        ["peer:Elio:one", "peer:Elio:two"]
    );
    // The third waits behind that turn, and the session ends before it is written.
    client.send(lead_says("lost-3")).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    client
        .send(json!({"kind": "session.stop", "requestId": "req_3", "sessionId": "ses_lost_arin"}))
        .await;
    tokio::time::timeout(Duration::from_secs(10), async {
        while !EXITS
            .lock()
            .unwrap()
            .iter()
            .any(|(session, _)| session == "ses_lost_arin")
        {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the session ends");

    // Offered again, the written delivery is ignored and the unwritten one reaches Arin.
    client.send(lead_says("lost-again")).await;
    let mut again = conversation_with(&mut client, "ses_lost_arin_2", 2).await;
    again.sort();
    assert_eq!(again, ["agent:three", "peer:Elio:three"]);
    let joined: Vec<_> = JOINS
        .lock()
        .unwrap()
        .iter()
        .filter(|join| join.0 == "wks_lost")
        .map(|join| join.2.clone())
        .collect();
    assert_eq!(joined, ["one", "three"]);
    let written = |delivery: &str| {
        let delivered = DELIVERED.lock().unwrap();
        delivered.iter().filter(|sent| *sent == delivery).count()
    };
    assert_eq!(
        ["dlv_lost_1", "dlv_lost_2", "dlv_lost_3"].map(written),
        [1, 1, 1]
    );

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn gives_a_delivery_again_when_the_core_refused_it() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_silent"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    let lead_says = |text: &'static str| json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_silent_lead", "text": text});
    let written = |items: Vec<String>| {
        let peers = items.into_iter().filter(|item| item.starts_with("peer:"));
        peers.collect::<Vec<_>>()
    };
    // The turn Arin joins with is not written, and reaches Arin when it is offered again.
    client.send(lead_says("silent-1")).await;
    let first = conversation_with(&mut client, "ses_silent_arin", 1).await;
    assert_eq!(written(first), Vec::<String>::new());
    client.send(lead_says("silent-1-again")).await;
    let items = conversation_with(&mut client, "ses_silent_arin", 3).await;
    assert_eq!(written(items), ["peer:Elio:one"]);

    // The second is not written either. The third, which waits behind it, still goes out.
    client.send(lead_says("silent-2")).await;
    let items = conversation_with(&mut client, "ses_silent_arin", 6).await;
    assert_eq!(written(items), ["peer:Elio:one", "peer:Elio:three"]);

    // Offered again, the unwritten one reaches Arin and the written one is ignored.
    client.send(lead_says("silent-2-again")).await;
    let items = conversation_with(&mut client, "ses_silent_arin", 8).await;
    assert_eq!(
        written(items),
        ["peer:Elio:one", "peer:Elio:three", "peer:Elio:two"]
    );
    let asked = |delivery: &str| {
        let delivered = DELIVERED.lock().unwrap();
        delivered.iter().filter(|sent| *sent == delivery).count()
    };
    assert_eq!(
        ["dlv_silent_1", "dlv_silent_2", "dlv_silent_3"].map(asked),
        [2, 2, 1]
    );

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keeps_waiting_deliveries_in_order_until_the_core_answers() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let running = Arc::clone(&core.running);
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_out"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_out_lead", "text": "out"}))
        .await;
    // Nothing asks an unanswering core again by itself, and the reason shows once.
    let asked = |delivery: &str| {
        let delivered = DELIVERED.lock().unwrap();
        delivered.iter().filter(|sent| *sent == delivery).count()
    };
    conversation_with(&mut client, "ses_out_arin", 1).await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    let all = ["dlv_out_one", "dlv_out_two", "dlv_out_three"];
    assert_eq!(all.map(asked), [1, 0, 0]);
    // It reached no provider, so a session host that is cut off now may start it.
    let kept = std::fs::read_to_string(&layout.turns).unwrap_or_default();
    assert!(!kept.contains("dlv_out_"), "{kept}");
    let runs = || running.get().unwrap()().turns;
    assert!(!runs().contains(&"ses_out_arin".to_owned()), "{:?}", runs());
    // The core says that it answers, and still does not answer for the first.
    says(&calls, CoreCall::Reached).await;
    tokio::time::timeout(Duration::from_secs(10), async {
        while asked("dlv_out_one") < 2 {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the core is asked again once it answers");
    assert_eq!(all.map(asked), [2, 0, 0]);
    let during = conversation_of(&mut client, "ses_out_arin").await;
    assert_eq!(during.len(), 1, "{during:?}");
    assert!(during[0].contains("turns_waiting"), "{during:?}");

    // Once the core answers, all three go out in order, each once.
    OUTAGE.store(false, std::sync::atomic::Ordering::SeqCst);
    says(&calls, CoreCall::Reached).await;
    let mut after = Vec::new();
    for _ in 0..4 {
        after = conversation_with(&mut client, "ses_out_arin", 8).await;
        if after.len() >= 8 {
            break;
        }
    }
    // The line that messages wait goes with the core's answer.
    assert!(after[1].contains("turns_waiting_over"), "{after:?}");
    assert_eq!(
        after[2..],
        [
            "peer:Elio:one",
            "agent:one",
            "peer:Elio:two",
            "agent:two",
            "peer:Elio:three",
            "agent:three"
        ]
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stops_a_session_whose_deliveries_the_core_does_not_answer_for() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_stuck"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    let lead_says = |text: &'static str| json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_stuck_lead", "text": text});
    client.send(lead_says("stuck")).await;
    assert_eq!(
        conversation_with(&mut client, "ses_stuck_arin", 1)
            .await
            .len(),
        1
    );
    client
        .send(json!({"kind": "session.stop", "requestId": "req_3", "sessionId": "ses_stuck_arin"}))
        .await;
    tokio::time::timeout(Duration::from_secs(10), async {
        while !EXITS
            .lock()
            .unwrap()
            .iter()
            .any(|(session, _)| session == "ses_stuck_arin")
        {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the session stops");
    // Its deliveries count as not written, so an offer of one joins Arin again.
    client.send(lead_says("stuck-again")).await;
    let joins = || {
        let joins = JOINS.lock().unwrap();
        joins.iter().filter(|join| join.0 == "wks_stuck").count()
    };
    tokio::time::timeout(Duration::from_secs(10), async {
        while joins() < 2 {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the delivery is performed again");
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn continues_an_agents_running_session_instead_of_starting_a_second_one() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_twin"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    // Each turn of the lead's delivers one turn to Arin; the second names a session of Arin's
    // that does not run.
    for (request, text, expected) in [("req_2", "twin-first", 2), ("req_3", "twin-again", 4)] {
        client
            .send(json!({"kind": "session.send", "requestId": request, "sessionId": "ses_twin_lead", "text": text}))
            .await;
        let working = conversation_with(&mut client, "ses_twin_working", expected).await;
        assert_eq!(working.len(), expected, "{text}: {working:?}");
    }
    // Both turns reached the session that runs, and no second session of Arin's started.
    let mut working = conversation_of(&mut client, "ses_twin_working").await;
    working.sort();
    assert_eq!(
        working,
        ["agent:one", "agent:two", "peer:Elio:one", "peer:Elio:two"]
    );
    assert!(
        conversation_of(&mut client, "ses_twin_idle")
            .await
            .is_empty()
    );
    let named = |count: usize| {
        let joins = RUNNING.lock().unwrap();
        let twin: Vec<_> = joins.iter().filter(|join| join.0 == "wks_twin").collect();
        assert_eq!(twin.len(), count);
        twin[count - 1].1.clone()
    };
    // The second join named the sessions that ran.
    let mut running = named(2);
    running.sort();
    assert_eq!(running, ["ses_twin_lead", "ses_twin_working"]);

    // The interface reopening Arin's lane joins without a turn, and gets the session that runs.
    client
        .send(json!({"kind": "application.command", "requestId": "req_4", "command": "room.join", "arguments": {"workspaceId": "wks_twin", "agentId": "agt_arin"}}))
        .await;
    loop {
        if let HostMessage::SessionOpenedMessage(opened) = client.next_message().await {
            assert_eq!(opened.session_id.as_str(), "ses_twin_working");
            break;
        }
    }
    assert!(named(3).contains(&"ses_twin_working".to_owned()));

    // The owner's turn for Arin arrives as a join, because the interface's lane names a session
    // that does not run. The core answers with the session that runs, which takes the turn as
    // the owner's message: no new process starts from it.
    client
        .send(json!({"kind": "application.command", "requestId": "req_5", "command": "room.join", "arguments": {"workspaceId": "wks_twin", "agentId": "agt_arin", "instruction": "owner-turn"}}))
        .await;
    let mut working = conversation_with(&mut client, "ses_twin_working", 6).await;
    working.sort();
    assert_eq!(
        working,
        [
            "agent:one",
            "agent:owner-turn",
            "agent:two",
            "peer:Elio:one",
            "peer:Elio:two",
            "user:owner-turn"
        ]
    );
    assert!(
        conversation_of(&mut client, "ses_twin_idle")
            .await
            .is_empty()
    );

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn opens_a_conversation_its_lead_started_as_the_workspaces_own_session() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_room"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_room_lead", "text": "start-own"}))
        .await;

    // The started conversation's session runs from its first turn without anyone opening it.
    let mut started_items = Vec::new();
    for _ in 0..100 {
        client
            .send(json!({"kind": "conversation.range", "requestId": "req_3", "sessionId": "ses_started", "direction": "before", "limit": 50}))
            .await;
        loop {
            match client.next_message().await {
                HostMessage::ConversationPageMessage(page) => {
                    started_items = texts(&page.items);
                    break;
                }
                HostMessage::RequestFailedMessage(_) => break,
                _ => {}
            }
        }
        if started_items.len() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // Its first turn is the start's delivery, never a turn the owner typed: the core counts only
    // a turn without a delivery as the owner's (ADR-0670).
    assert_eq!(
        started_items,
        ["peer:Elio:first-turn", "agent:first-turn"],
        "{started_items:?}"
    );
    assert!(DELIVERED.lock().unwrap().iter().any(|id| id == "dlv_start"));

    // Opening the new conversation finds that session, as its own.
    client
        .send(json!({"kind": "session.open", "requestId": "req_4", "workspaceId": "wks_started"}))
        .await;
    loop {
        if let HostMessage::SessionOpenedMessage(opened) = client.next_message().await {
            assert_eq!(opened.session_id.as_str(), "ses_started");
            break;
        }
    }

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn gives_the_first_turn_to_a_conversation_the_owner_opened_while_it_joined() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_room"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_room_lead", "text": "start-opened"}))
        .await;
    // The owner opens the started conversation while the core prepares its lead's join, which
    // took the pending start: the session starts without input.
    for _ in 0..200 {
        if JOINS
            .lock()
            .unwrap()
            .iter()
            .any(|join| join.0 == "wks_opened")
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    client
        .send(json!({"kind": "session.open", "requestId": "req_3", "workspaceId": "wks_opened"}))
        .await;
    loop {
        if let HostMessage::SessionOpenedMessage(opened) = client.next_message().await {
            assert_eq!(opened.session_id.as_str(), "ses_opened");
            break;
        }
    }

    // The join's launch names that session, which then receives the first turn.
    let mut items = Vec::new();
    for _ in 0..100 {
        client
            .send(json!({"kind": "conversation.range", "requestId": "req_4", "sessionId": "ses_opened", "direction": "before", "limit": 50}))
            .await;
        loop {
            match client.next_message().await {
                HostMessage::ConversationPageMessage(page) => {
                    items = texts(&page.items);
                    break;
                }
                HostMessage::RequestFailedMessage(_) => break,
                _ => {}
            }
        }
        if items.len() >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(
        items,
        ["peer:Elio:first-turn", "agent:first-turn"],
        "{items:?}"
    );
    assert!(
        DELIVERED
            .lock()
            .unwrap()
            .iter()
            .any(|id| id == "dlv_opened")
    );

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

/// The `room_delivery_failed` lines of a session's conversation.
async fn delivery_failures(client: &mut Client, session: &str) -> Vec<Value> {
    client
        .send(json!({"kind": "conversation.range", "requestId": "req_failures", "sessionId": session, "direction": "before", "limit": 50}))
        .await;
    loop {
        match client.next_message().await {
            HostMessage::ConversationPageMessage(page) => {
                let items = serde_json::to_value(&page.items).unwrap();
                return items
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|item| item["code"] == "room_delivery_failed")
                    .cloned()
                    .collect();
            }
            HostMessage::RequestFailedMessage(_) => return Vec::new(),
            _ => {}
        }
    }
}

/// Waits until the session's conversation shows `count` failed deliveries, and answers them.
async fn delivery_failures_with(client: &mut Client, session: &str, count: usize) -> Vec<Value> {
    let mut found = Vec::new();
    for _ in 0..100 {
        found = delivery_failures(client, session).await;
        if found.len() >= count {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    found
}

fn joins_of(workspace: &str) -> usize {
    JOINS
        .lock()
        .unwrap()
        .iter()
        .filter(|join| join.0 == workspace)
        .count()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shows_an_agent_that_fails_at_start_with_its_failures_in_a_row() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut watcher = Client::connect(&layout).await;
    watcher.send(json!({"kind": "sessions.watch"})).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_fail"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_fail_lead", "text": "fail-1"}))
        .await;

    // Haru's session took the turn, failed it, and ended as failed rather than as working.
    let ended = loop {
        if let HostMessage::SessionStatusMessage(status) = watcher.next_message().await
            && status.session_id.as_str() == "ses_fail_haru"
            && status.status == SessionStatusMessageStatus::Ended
        {
            break status;
        }
    };
    assert_eq!(
        serde_json::to_value(ended.end_reason).unwrap(),
        json!("failed")
    );

    // The conversation that mentioned Haru shows one line for it, with the provider's reason.
    let lines = delivery_failures_with(&mut client, "ses_fail_lead", 1).await;
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0]["kind"], "lervo_notice");
    assert_eq!(
        lines[0]["parameters"],
        json!({
            "code": "error_during_execution",
            "stage": "start",
            "agentId": "agt_haru",
            "attempts": 1
        })
    );

    // The core does not offer a taken delivery again; a repeat changes nothing.
    client
        .send(json!({"kind": "session.send", "requestId": "req_repeat", "sessionId": "ses_fail_lead", "text": "fail-1"}))
        .await;
    for _ in 0..100 {
        let replies = conversation_of(&mut client, "ses_fail_lead").await;
        if replies
            .iter()
            .filter(|text| *text == "agent:fail-1")
            .count()
            == 2
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(joins_of("wks_fail"), 1);
    assert_eq!(
        delivery_failures(&mut client, "ses_fail_lead").await.len(),
        1
    );

    // A new mention starts Haru again, and its failure counts as the second in a row.
    client
        .send(json!({"kind": "session.send", "requestId": "req_new", "sessionId": "ses_fail_lead", "text": "fail-2"}))
        .await;
    let lines = delivery_failures_with(&mut client, "ses_fail_lead", 2).await;
    assert_eq!(joins_of("wks_fail"), 2);
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[1]["parameters"]["attempts"], 2);
    assert_eq!(lines[1]["parameters"].get("held"), None);

    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn takes_a_session_that_worked_before_its_turn_failed_as_started() {
    let directory = tempfile::tempdir().unwrap();
    let (layout, stop, serving) = started(directory.path().join("host")).await;
    let mut watcher = Client::connect(&layout).await;
    watcher.send(json!({"kind": "sessions.watch"})).await;
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_1", "workspaceId": "wks_late"}))
        .await;
    let HostMessage::SessionOpenedMessage(_) = client.next_message().await else {
        panic!("expected session.opened")
    };
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_late_lead", "text": "late-haru"}))
        .await;
    let ended = loop {
        if let HostMessage::SessionStatusMessage(status) = watcher.next_message().await
            && status.session_id.as_str() == "ses_late_haru"
            && status.status == SessionStatusMessageStatus::Ended
        {
            break status;
        }
    };
    // The provider exited with a failure after it worked: no start failure, and no line.
    assert_eq!(
        serde_json::to_value(ended.end_reason).unwrap(),
        json!("provider_exited")
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(
        delivery_failures(&mut client, "ses_late_lead")
            .await
            .is_empty()
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

/// Sends `call` from the core, once its host listens.
async fn says(calls: &OnceLock<CallSink>, call: CoreCall) {
    for _ in 0..200 {
        if let Some(sink) = calls.get() {
            return sink(call);
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the host listens for no calls");
}

/// A turn the core sends on its own, for an agent of `workspace`.
fn call(delivery: &str, workspace: &str, agent: &str, session: Option<&str>) -> CoreCall {
    CoreCall::Deliver(RoomDelivery {
        delivery_id: delivery.to_owned(),
        workspace_id: workspace.to_owned(),
        agent_id: agent.to_owned(),
        session_id: session.map(str::to_owned),
        source_session_id: None,
        text: delivery.to_owned(),
    })
}

/// What the hosts told their cores about the deliveries that start with `prefix`.
fn told(prefix: &str) -> Vec<String> {
    let told = TOLD.lock().unwrap();
    let about = |line: &&String| {
        line.split(':')
            .nth(1)
            .is_some_and(|id| id.starts_with(prefix))
    };
    told.iter().filter(about).cloned().collect()
}

/// Waits until the hosts told their cores `count` things about the deliveries of `prefix`.
async fn told_with(prefix: &str, count: usize) -> Vec<String> {
    for _ in 0..200 {
        if told(prefix).len() >= count {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    told(prefix)
}

/// Waits until the turns file says what `holds` looks for, and gives what it said last. The host
/// saves after the core heard, so a read right after `told_with` may come before the save.
async fn saved(layout: &Layout, holds: impl Fn(&str) -> bool) -> String {
    let mut kept = String::new();
    for _ in 0..200 {
        kept = std::fs::read_to_string(&layout.turns).unwrap_or_default();
        if holds(&kept) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    kept
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn starts_a_turn_the_core_sends_while_no_session_runs() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    says(&calls, call("rest_1", "wks_call_rest", "agt_arin", None)).await;
    assert_eq!(
        told_with("rest_", 1).await,
        ["written:rest_1:ses_call_rest"]
    );
    let mut client = Client::connect(&layout).await;
    assert_eq!(
        conversation_with(&mut client, "ses_call_rest", 2).await,
        ["peer:Elio:rest_1", "agent:rest_1"]
    );
    // The decoder hears that the turn ended once the session no longer counts it as running, so
    // a core it tells of the end never finds it in a later list (pli_18bc49f9).
    assert_eq!(
        told_with("ended_dec_ses_call_rest", 1).await,
        ["asked:ended_dec_ses_call_rest:false"]
    );
    // An agent that cannot join gets nothing, and the core hears why.
    says(&calls, call("rest_2", "wks_call_rest", "agt_tarin", None)).await;
    assert_eq!(
        told_with("rest_2", 1).await,
        ["returned:rest_2:mention_target_inactive"]
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reaches_the_core_at_its_start_and_when_the_core_ended_and_never_else() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (calls, woken) = (Arc::clone(&core.calls), Arc::clone(&core.woken));
    let (_, stop, serving) = started_with(directory.path().join("host"), core).await;
    let woken = || woken.load(std::sync::atomic::Ordering::SeqCst);
    let until = async |count: usize| {
        for _ in 0..100 {
            if woken() >= count {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        woken()
    };
    assert_eq!(until(1).await, 1, "no window is open");
    says(&calls, CoreCall::Lost).await;
    assert_eq!(until(2).await, 2);
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(woken(), 2, "nothing asks by itself");
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn starts_a_turn_once_and_says_again_that_it_was_written() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (_, stop, serving) = started_with(directory.path().join("host"), core).await;
    let offer = || call("once_1", "wks_call_once", "agt_arin", None);
    // Both arrive before the first is written, and a third after a core that forgot it.
    says(&calls, offer()).await;
    says(&calls, offer()).await;
    assert_eq!(
        told_with("once_", 1).await[0],
        "written:once_1:ses_call_once"
    );
    let before = told("once_").len();
    says(&calls, offer()).await;
    let after = told_with("once_", before + 1).await;
    assert!(after.len() > before, "{after:?}");
    assert!(
        after
            .iter()
            .all(|line| line == "written:once_1:ses_call_once")
    );
    let sent = {
        let delivered = DELIVERED.lock().unwrap();
        delivered.iter().filter(|id| *id == "once_1").count()
    };
    assert_eq!(sent, 1);
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn starts_nothing_for_an_agent_the_owner_stopped_until_the_owner_writes() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let running = Arc::clone(&core.running);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_stop";
    says(&calls, call("stop_1", "wks_call_stop", "agt_arin", None)).await;
    assert_eq!(
        told_with("stop_", 1).await,
        ["written:stop_1:ses_call_stop"]
    );
    assert_eq!(
        running.get().unwrap()().turns,
        [session],
        "the core can ask what runs"
    );
    // The second waits behind the running turn when the owner presses Stop.
    let next = |id: &str| call(id, "wks_call_stop", "agt_arin", Some(session));
    says(&calls, next("stop_2")).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_1", "sessionId": session}))
        .await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    says(&calls, next("stop_7")).await;
    for id in ["stop_2", "stop_7"] {
        assert_eq!(
            told_with(id, 1).await,
            [format!("returned:{id}:owner_stopped")]
        );
    }
    // The core heard of the stop, and nothing had to be asked of it.
    assert_eq!(told(session), [format!("stopped:{session}")]);
    assert_eq!(told("dec_ses_call_stop"), Vec::<String>::new());
    // The host marks the stop saved once its own save and the provider's stop are done too, which
    // on a slow machine is after the core heard it.
    let unsaved = || running.get().unwrap()().unsaved_stops;
    for _ in 0..100 {
        if unsaved().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(unsaved(), Vec::<String>::new());
    // A turn that was on its way goes back too, after the stopped turn has ended.
    tokio::time::sleep(Duration::from_millis(300)).await;
    says(&calls, next("stop_3")).await;
    assert_eq!(
        told_with("stop_3", 1).await,
        ["returned:stop_3:owner_stopped"]
    );
    let peers = |items: Vec<String>| {
        let peers = items.into_iter().filter(|item| item.starts_with("peer:"));
        peers.collect::<Vec<_>>()
    };
    let items = conversation_of(&mut client, session).await;
    assert_eq!(peers(items), ["peer:Elio:stop_1"]);

    // The stop outlasts the session and the session host.
    client
        .send(json!({"kind": "session.stop", "requestId": "req_4", "sessionId": session}))
        .await;
    for _ in 0..200 {
        if EXITS.lock().unwrap().iter().any(|exit| exit.0 == session) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    says(&calls, next("stop_5")).await;
    assert_eq!(
        told_with("stop_5", 1).await,
        ["returned:stop_5:owner_stopped"]
    );
    says(&calls, call("stop_6", "wks_call_stop", "agt_arin", None)).await;
    assert_eq!(
        told_with("stop_6", 1).await,
        ["returned:stop_6:owner_stopped"]
    );
    let mut client = Client::connect(&layout).await;
    client
        .send(json!({"kind": "application.command", "requestId": "req_3", "command": "room.join", "arguments": {"workspaceId": "wks_call_stop", "agentId": "agt_arin"}}))
        .await;
    loop {
        if let HostMessage::SessionOpenedMessage(_) = client.next_message().await {
            break;
        }
    }

    // Once the owner writes there, the next turn starts, and no returned one comes back alone.
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": session, "text": "go on"}))
        .await;
    conversation_with(&mut client, session, 3).await;
    // Both kinds of turn counted as running when the core heard of them.
    assert_eq!(told("go on")[0], "asked:go on:true");
    assert_eq!(told("run_stop_1"), ["asked:run_stop_1:true"]);
    says(&calls, next("stop_4")).await;
    assert_eq!(
        told_with("stop_4", 1).await,
        ["written:stop_4:ses_call_stop"]
    );
    let items = conversation_with(&mut client, session, 5).await;
    assert_eq!(peers(items), ["peer:Elio:stop_1", "peer:Elio:stop_4"]);
    // Offered again after the owner wrote, the returned one is a turn like any other.
    says(&calls, next("stop_2")).await;
    assert_eq!(
        told_with("stop_2", 2).await,
        [
            "returned:stop_2:owner_stopped",
            "written:stop_2:ses_call_stop"
        ]
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keeps_a_waiting_turn_at_a_stop_when_the_core_takes_none_back() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_old_stop";
    says(&calls, call("old_1", "wks_old_stop", "agt_arin", None)).await;
    told_with("old_1", 1).await;
    says(
        &calls,
        call("old_2", "wks_old_stop", "agt_arin", Some(session)),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_1", "sessionId": session}))
        .await;
    // An older core would lose a turn it got back, so it goes out as before.
    assert_eq!(told_with("old_2", 1).await, ["written:old_2:ses_old_stop"]);
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn takes_delivered_turns_again_once_a_late_answer_ends_the_turn() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let session = "ses_call_late_end";
    // The read of the first turn's end stops waiting for its answer, which comes later; the
    // second turn waits for it, as it waited on 2026-12-04 until the session host restarted.
    says(
        &calls,
        call("late_end_1", "wks_call_late_end", "agt_arin", None),
    )
    .await;
    assert_eq!(
        told_with("late_end_", 1).await,
        ["written:late_end_1:ses_call_late_end"]
    );
    says(
        &calls,
        call("late_end_2", "wks_call_late_end", "agt_arin", Some(session)),
    )
    .await;
    assert_eq!(
        told_with("late_end_", 2).await,
        [
            "written:late_end_1:ses_call_late_end",
            "written:late_end_2:ses_call_late_end"
        ]
    );
    let mut client = Client::connect(&layout).await;
    assert_eq!(
        conversation_with(&mut client, session, 4).await,
        [
            "peer:Elio:late_end_1",
            "agent:late_end_1",
            "peer:Elio:late_end_2",
            "agent:late_end_2"
        ]
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn returns_the_turns_a_session_ended_before_writing() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_end";
    says(&calls, call("end_1", "wks_call_end", "agt_arin", None)).await;
    assert_eq!(told_with("end_", 1).await, ["written:end_1:ses_call_end"]);
    says(
        &calls,
        call("end_2", "wks_call_end", "agt_arin", Some(session)),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    client
        .send(json!({"kind": "session.stop", "requestId": "req_1", "sessionId": session}))
        .await;
    assert_eq!(
        told_with("end_2", 1).await,
        ["returned:end_2:session_ended"]
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn starts_no_turn_twice_after_the_session_host_was_cut_off() {
    let directory = tempfile::tempdir().unwrap();
    let state = directory.path().join("host");
    std::fs::create_dir_all(&state).unwrap();
    // The session host before this one wrote `cut_1` and was cut off while it wrote `cut_2`.
    std::fs::write(
        state.join("turns.json"),
        r#"{"turns":[{"id":"cut_1","session":"ses_call_cut","phase":"written"},{"id":"cut_2","session":"ses_call_cut","phase":"writing"},{"id":"cut_3","session":"ses_call_cut","phase":"asking"},{"id":"msg_000000000000000000000001","session":"ses_call_cut","phase":"writing"}],"stopped":[],"notices":[]}"#,
    )
    .unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(state, core).await;
    // The core that starts offers them before it heard of any.
    for id in ["cut_1", "cut_2"] {
        says(&calls, call(id, "wks_call_cut", "agt_arin", None)).await;
    }
    says(&calls, CoreCall::Watching).await;
    let told = told_with("cut_", 2).await;
    assert!(
        told.contains(&"written:cut_1:ses_call_cut".to_owned()),
        "{told:?}"
    );
    assert!(
        told.contains(&"unknown:cut_2:cut_off".to_owned()),
        "{told:?}"
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(joins_of("wks_call_cut"), 0, "neither was started again");
    // Of the owner's message nobody can tell either, and the core is told whose session it was.
    assert_eq!(
        told_with("msg_000000000000000000000001", 1).await,
        ["unknown:msg_000000000000000000000001:ses_call_cut:cut_off"]
    );
    // Once the core heard, nothing is left, and the owner can start the unknown one again.
    let nothing = r#"{"ended":[],"notices":[],"stopped":[],"turns":[]}"#;
    assert_eq!(saved(&layout, |kept| kept == nothing).await, nothing);
    says(&calls, call("cut_2", "wks_call_cut", "agt_arin", None)).await;
    for _ in 0..100 {
        if joins_of("wks_call_cut") == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(joins_of("wks_call_cut"), 1);
    // The one that was still asked of the core reached no provider, so it starts.
    says(&calls, call("cut_3", "wks_call_cut", "agt_arin", None)).await;
    assert_eq!(told_with("cut_3", 1).await, ["written:cut_3:ses_call_cut"]);
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reports_again_to_the_next_core_what_the_last_one_did_not_take() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (calls, deaf) = (Arc::clone(&core.calls), Arc::clone(&core.deaf));
    let running = Arc::clone(&core.running);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    deaf.store(true, std::sync::atomic::Ordering::SeqCst);
    says(&calls, call("back_1", "wks_call_back", "agt_arin", None)).await;
    let mut client = Client::connect(&layout).await;
    conversation_with(&mut client, "ses_call_back", 2).await;
    let kept = std::fs::read_to_string(&layout.turns).unwrap();
    assert!(
        kept.contains("back_1") && kept.contains("written"),
        "{kept}"
    );
    assert_eq!(told("back_"), Vec::<String>::new());
    assert_eq!(
        running.get().unwrap()().turns,
        Vec::<String>::new(),
        "its turn ended"
    );
    deaf.store(false, std::sync::atomic::Ordering::SeqCst);
    says(&calls, CoreCall::Watching).await;
    assert_eq!(
        told_with("back_", 1).await,
        ["written:back_1:ses_call_back"]
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn writes_no_turn_it_could_not_save_first() {
    let directory = tempfile::tempdir().unwrap();
    let state = directory.path().join("host");
    // A directory where the saved state is written first, so no save succeeds.
    std::fs::create_dir_all(state.join("turns.tmp")).unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(state, core).await;
    says(&calls, call("full_1", "wks_call_full", "agt_arin", None)).await;
    assert_eq!(
        told_with("full_", 1).await,
        ["returned:full_1:turn_not_saved"]
    );
    let mut client = Client::connect(&layout).await;
    let items = conversation_of(&mut client, "ses_call_full").await;
    assert_eq!(items, Vec::<String>::new());
    // The core never believed that it runs.
    let heard = DELIVERED.lock().unwrap().contains(&"full_1".to_owned());
    assert!(!heard);
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keeps_a_stop_the_core_did_not_save_and_says_so() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (calls, deaf) = (Arc::clone(&core.calls), Arc::clone(&core.deaf));
    let running = Arc::clone(&core.running);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_kept";
    let unsaved = || running.get().unwrap()().unsaved_stops;
    says(&calls, call("kept_1", "wks_call_kept", "agt_arin", None)).await;
    conversation_with(&mut client, session, 2).await;
    deaf.store(true, std::sync::atomic::Ordering::SeqCst);
    // No turn runs when the owner presses Stop.
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_1", "sessionId": session}))
        .await;
    let items = conversation_with(&mut client, session, 3).await;
    // With no turn, the provider is asked nothing.
    assert!(items[2].contains("stop_unsaved"), "{items:?}");
    assert!(!items.iter().any(|item| item.contains("stop-turn")));
    assert_eq!(unsaved(), [session]);
    let kept = std::fs::read_to_string(&layout.turns).unwrap();
    assert!(
        kept.contains(r#"{"saved":false,"session":"ses_call_kept"}"#),
        "{kept}"
    );
    // The next core saves it. The stop holds, and it is told no more.
    says(&calls, CoreCall::StopSaved(session.to_owned())).await;
    for _ in 0..100 {
        if unsaved().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(unsaved(), Vec::<String>::new());
    deaf.store(false, std::sync::atomic::Ordering::SeqCst);
    says(
        &calls,
        call("kept_2", "wks_call_kept", "agt_arin", Some(session)),
    )
    .await;
    assert_eq!(
        told_with("kept_2", 1).await,
        ["returned:kept_2:owner_stopped"]
    );
    // A stop the owner ended by writing is never told afterwards.
    deaf.store(true, std::sync::atomic::Ordering::SeqCst);
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_2", "sessionId": session}))
        .await;
    client
        .send(json!({"kind": "session.send", "requestId": "req_3", "sessionId": session, "text": "carry on"}))
        .await;
    told_with("carry on", 1).await;
    assert_eq!(unsaved(), Vec::<String>::new());
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stops_the_provider_at_once_while_the_core_answers_nothing() {
    let session = "ses_call_hang";
    let _ = std::fs::remove_file(hang_marker(session));
    let given = || std::fs::read_to_string(hang_marker(session)).unwrap_or_default();
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    says(&calls, call("hang_1", "wks_call_hang", "agt_arin", None)).await;
    told_with("hang_1", 1).await;
    says(
        &calls,
        call("hang_2", "wks_call_hang", "agt_arin", Some(session)),
    )
    .await;
    // The provider streams, and the session waits for the core to read it, for good.
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(given(), "hang_1\n");
    let pressed = std::time::Instant::now();
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_1", "sessionId": session}))
        .await;
    while !given().contains("stop-turn") {
        assert!(pressed.elapsed() < Duration::from_secs(1), "{}", given());
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // It is not said to have stopped before it did: nobody can read that its turn ended, so it is
    // ended.
    let HostMessage::SessionInterruptedMessage(_) = client.next_message().await else {
        panic!("the stop is answered")
    };
    assert!(pressed.elapsed() > Duration::from_millis(1900));
    // The core heard of it first, and what waited does not start.
    assert_eq!(told(session), [format!("stopped:{session}")]);
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(given(), "hang_1\nstop-turn\n");
    let _ = std::fs::remove_file(hang_marker(session));
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ends_a_stopped_session_whose_output_the_core_does_not_read() {
    // Removing a conversation stops its sessions first. A stop waited behind the core's reading
    // of the output, which a loaded core answers late, so removing failed (pli_fb018db9).
    let session = "ses_call_unread";
    let _ = std::fs::remove_file(hang_marker(session));
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    says(
        &calls,
        call("unread_1", "wks_call_unread", "agt_arin", None),
    )
    .await;
    told_with("unread_1", 1).await;
    says(
        &calls,
        call("unread_2", "wks_call_unread", "agt_arin", Some(session)),
    )
    .await;
    // The provider streams, and the session waits for the core to read it, for good.
    tokio::time::sleep(Duration::from_millis(500)).await;
    let pressed = std::time::Instant::now();
    client
        .send(json!({"kind": "session.stop", "requestId": "req_1", "sessionId": session}))
        .await;
    tokio::time::timeout(Duration::from_secs(14), async {
        while !EXITS
            .lock()
            .unwrap()
            .iter()
            .any(|(ended, _)| ended == session)
        {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the stopped session ends within the interface's wait");
    assert!(pressed.elapsed() < Duration::from_secs(14));
    let _ = std::fs::remove_file(hang_marker(session));
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn writes_no_message_the_owner_stopped_while_the_core_prepared_it() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_slow";
    says(&calls, call("slow_1", "wks_call_slow", "agt_arin", None)).await;
    conversation_with(&mut client, session, 2).await;
    client
        .send(json!({"kind": "session.send", "requestId": "req_1", "sessionId": session, "text": "slow words"}))
        .await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    // Another waits behind it when the owner presses Stop.
    client
        .send(json!({"kind": "session.send", "requestId": "req_3", "sessionId": session, "text": "queued words"}))
        .await;
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_2", "sessionId": session}))
        .await;
    // Both messages fail, so the interface gives their text back.
    let mut failed = Vec::new();
    while failed.len() < 2 {
        if let HostMessage::RequestFailedMessage(message) = client.next_message().await {
            failed.push(message.request_id.as_str().to_owned());
        }
    }
    assert_eq!(failed, ["req_1", "req_3"]);
    // The core never heard of the one that waited.
    assert_eq!(told("queued words"), Vec::<String>::new());
    tokio::time::sleep(Duration::from_millis(300)).await;
    let items = conversation_of(&mut client, session).await;
    assert!(
        !items.iter().any(|item| item.contains("words")),
        "{items:?}"
    );
    // What the owner writes next goes out.
    client
        .send(json!({"kind": "session.send", "requestId": "req_4", "sessionId": session, "text": "now this"}))
        .await;
    let items = conversation_with(&mut client, session, 5).await;
    assert!(
        items.iter().any(|item| item.contains("now this")),
        "{items:?}"
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn says_when_nothing_could_save_a_stop() {
    let directory = tempfile::tempdir().unwrap();
    let state = directory.path().join("host");
    let core = FakeCore::default();
    let (calls, deaf) = (Arc::clone(&core.calls), Arc::clone(&core.deaf));
    let (layout, stop, serving) = started_with(state.clone(), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_unkept";
    says(
        &calls,
        call("unkept_2", "wks_call_unkept", "agt_arin", None),
    )
    .await;
    conversation_with(&mut client, session, 2).await;
    deaf.store(true, std::sync::atomic::Ordering::SeqCst);
    // A save may still be on its way.
    while std::fs::create_dir(state.join("turns.tmp")).is_err() {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_1", "sessionId": session}))
        .await;
    let mut items = Vec::new();
    for _ in 0..100 {
        items = conversation_of(&mut client, session).await;
        if items.iter().any(|item| item.contains("stop_unkept")) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        items.iter().any(|item| item.contains("stop_unkept")),
        "{items:?}"
    );
    // It still holds while this session host runs.
    deaf.store(false, std::sync::atomic::Ordering::SeqCst);
    says(
        &calls,
        call("unkept_3", "wks_call_unkept", "agt_arin", Some(session)),
    )
    .await;
    assert_eq!(
        told_with("unkept_3", 1).await,
        ["returned:unkept_3:owner_stopped"]
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

/// A turn runs in a `ses_call_force_` session.
async fn forced(
    case: &str,
) -> (
    String,
    Client,
    Arc<OnceLock<CallSink>>,
    tempfile::TempDir,
    oneshot::Sender<()>,
    Serving,
) {
    let session = format!("ses_call_force_{case}");
    let _ = std::fs::remove_file(force_marker(&session));
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let client = Client::connect(&layout).await;
    let id = format!("force_{case}_1");
    says(
        &calls,
        call(&id, &format!("wks_call_force_{case}"), "agt_arin", None),
    )
    .await;
    told_with(&id, 1).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    (session, client, calls, directory, stop, serving)
}

/// Presses Stop, and answers how long it took until `gone` was.
async fn press_stop(client: &mut Client, session: &str, gone: impl Fn() -> bool) -> Duration {
    let pressed = std::time::Instant::now();
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_stop", "sessionId": session}))
        .await;
    while !gone() && pressed.elapsed() < Duration::from_secs(6) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    pressed.elapsed()
}

/// Whether the session's stored conversation holds a `turn_ended` mark, which `texts` leaves out.
async fn marked(client: &mut Client, session: &str) -> bool {
    for _ in 0..100 {
        client
            .send(json!({"kind": "conversation.range", "requestId": "req_marks", "sessionId": session, "direction": "before", "limit": 50}))
            .await;
        loop {
            match client.next_message().await {
                HostMessage::ConversationPageMessage(page) if page.items.iter().any(turn_ended) => {
                    return true;
                }
                HostMessage::ConversationPageMessage(_) | HostMessage::RequestFailedMessage(_) => {
                    break;
                }
                _ => {}
            }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

/// Waits until the turns file says that a message of the owner's is being written to its provider.
async fn writes_a_message(turns: &std::path::Path) -> bool {
    for _ in 0..200 {
        let kept = std::fs::read_to_string(turns).unwrap_or_default();
        let kept: Value = serde_json::from_str(&kept).unwrap_or_default();
        let writing = |entry: &Value| {
            entry["id"]
                .as_str()
                .is_some_and(|id| id.starts_with("msg_"))
                && entry["phase"] == "writing"
        };
        if kept["turns"]
            .as_array()
            .is_some_and(|turns| turns.iter().any(writing))
        {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

/// Waits until a fake core heard the owner's message `text`.
async fn heard(text: &str) -> bool {
    for _ in 0..200 {
        if NUMBERED
            .lock()
            .unwrap()
            .iter()
            .any(|(_, words)| words == text)
        {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

/// Waits until the session's conversation holds a notice of `code`.
async fn noticed(client: &mut Client, session: &str, code: &str) -> Vec<String> {
    let mut items = Vec::new();
    for _ in 0..100 {
        items = conversation_of(client, session).await;
        if items.iter().any(|item| item.contains(code)) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    items
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_a_provider_that_does_not_stop_with_its_command_and_nothing_else() {
    let mut other = std::process::Command::new("/bin/sleep")
        .arg("30")
        .spawn()
        .unwrap();
    let (session, mut client, _calls, _directory, stop, serving) = forced("kill").await;
    let processes = forced_processes(&session);
    assert_eq!(processes.len(), 2);
    assert!(processes.iter().all(|process| lives(*process)));
    let took = press_stop(&mut client, &session, || {
        !processes.iter().any(|process| lives(*process))
    })
    .await;
    assert!(
        took > Duration::from_millis(1900),
        "{took:?}: it has two seconds to stop"
    );
    assert!(took < Duration::from_millis(3500), "{took:?}");
    assert!(lives(other.id()), "another agent's or the owner's process");
    assert!(lives(std::process::id()));
    let items = noticed(&mut client, &session, "stopped_with_work").await;
    assert!(
        items.iter().any(|item| item.contains("stopped_with_work")),
        "{items:?}"
    );
    // The turn it was ended in is marked as ended, so the next message starts a turn of its own
    // (Orin on #1194).
    assert!(
        marked(&mut client, &session).await,
        "no turn_ended after the forced end"
    );
    other.kill().unwrap();
    other.wait().unwrap();
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_a_provider_that_reads_nothing() {
    let (session, mut client, _calls, _directory, stop, serving) = forced("full").await;
    let processes = forced_processes(&session);
    // More than its input holds, so the session itself waits to write.
    client
        .send(json!({"kind": "session.send", "requestId": "req_1", "sessionId": session, "text": "x".repeat(200_000)}))
        .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let took = press_stop(&mut client, &session, || !lives(processes[0])).await;
    assert!(took < Duration::from_millis(3500), "{took:?}");
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_a_resting_provider_that_never_reads_the_message_stopped_on_its_way() {
    let (session, mut client, _calls, directory, stop, serving) = forced("deaf").await;
    let processes = forced_processes(&session);
    conversation_with(&mut client, &session, 2).await;
    // More than its input holds, so the message is still on its way when the owner presses Stop.
    client
        .send(json!({"kind": "session.send", "requestId": "req_1", "sessionId": session, "text": "x".repeat(200_000)}))
        .await;
    // A stop before the provider has any of it ends only the asking, so it waits for the writing.
    let turns = Layout::at(directory.path().join("host")).turns;
    assert!(
        writes_a_message(&turns).await,
        "the message was never written"
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    let pressed = std::time::Instant::now();
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_stop", "sessionId": session}))
        .await;
    let mut answers = Vec::new();
    while answers.len() < 2 {
        match client.next_message().await {
            HostMessage::SessionInterruptedMessage(_) => {
                // Nothing reads what the provider does, so it is said to have stopped only once
                // it was ended.
                assert!(!lives(processes[0]), "stopped before the provider ended");
                answers.push("interrupted".to_owned());
            }
            HostMessage::RequestFailedMessage(failed) => {
                let code = serde_json::to_value(failed.code).unwrap();
                answers.push(format!(
                    "{}:{}",
                    failed.request_id.as_str(),
                    code.as_str().unwrap()
                ));
            }
            _ => {}
        }
    }
    assert!(pressed.elapsed() > Duration::from_millis(1900));
    assert!(pressed.elapsed() < Duration::from_millis(3500));
    // The interface gets the words back, as the agent never had them.
    assert!(
        answers.contains(&"req_1:session_ended".to_owned()),
        "{answers:?}"
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_no_provider_that_rests_and_shows_nothing_stopped() {
    let (session, mut client, _calls, _directory, stop, serving) = forced("idle").await;
    let processes = forced_processes(&session);
    conversation_with(&mut client, &session, 2).await;
    press_stop(&mut client, &session, || false).await;
    assert!(lives(processes[0]));
    let items = conversation_of(&mut client, &session).await;
    assert!(!items.iter().any(|item| item.contains("stop")), "{items:?}");
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_no_turn_that_started_after_the_stop() {
    let (session, mut client, _calls, _directory, stop, serving) = forced("obeys").await;
    let processes = forced_processes(&session);
    conversation_with(&mut client, &session, 2).await;
    // A turn that answers at once, then a stop, then a turn that runs on.
    for (request, text) in [("req_1", "first"), ("req_2", "second")] {
        client
            .send(json!({"kind": "session.send", "requestId": request, "sessionId": session, "text": text}))
            .await;
        if request == "req_1" {
            client
                .send(json!({"kind": "session.interrupt", "requestId": "req_stop", "sessionId": session}))
                .await;
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    }
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(lives(processes[0]));
    let items = noticed(&mut client, &session, "second").await;
    assert!(
        items.iter().any(|item| item.contains("second")),
        "{items:?}"
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_a_command_whose_own_parent_is_gone_and_leaves_lervos_own() {
    let (session, mut client, _calls, _directory, stop, serving) = forced("orphan").await;
    let processes = forced_processes(&session);
    assert_eq!(processes.len(), 3);
    press_stop(&mut client, &session, || {
        !lives(processes[0]) && !lives(processes[1])
    })
    .await;
    assert!(!lives(processes[0]) && !lives(processes[1]));
    assert!(
        lives(processes[2]),
        "what Lervo runs behind a session serves other agents too"
    );
    let items = noticed(&mut client, &session, "stopped_work_left").await;
    assert!(
        items.iter().any(|item| item.contains("stopped_work_left")),
        "{items:?}"
    );
    let _ = std::process::Command::new("/bin/kill")
        .arg(processes[2].to_string())
        .status();
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sees_that_a_provider_ended_while_something_holds_its_output_open() {
    let (session, mut client, _calls, _directory, stop, serving) = forced("held").await;
    let processes = forced_processes(&session);
    press_stop(&mut client, &session, || !lives(processes[0])).await;
    assert!(lives(processes[2]), "it holds the output");
    let items = noticed(&mut client, &session, "stopped_work_left").await;
    assert!(
        items.iter().any(|item| item.contains("stopped_work_left")),
        "{items:?}"
    );
    let _ = std::process::Command::new("/bin/kill")
        .arg(processes[2].to_string())
        .status();
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tells_watching_connections_whether_the_core_could_be_reached() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    client.send(json!({"kind": "sessions.watch"})).await;
    let not_found = CoreCall::Unreachable(Some("core_program_not_found"));
    for (call, unreachable) in [(not_found, true), (CoreCall::Reached, false)] {
        tokio::time::sleep(Duration::from_millis(100)).await;
        says(&calls, call).await;
        loop {
            if let HostMessage::NoticeMessage(notice) = client.next_message().await {
                assert_eq!(notice.code.as_str(), "core_unreachable");
                let parameters = serde_json::to_value(&notice.parameters).unwrap();
                assert_eq!(parameters["unreachable"], json!(unreachable));
                let reason = unreachable.then(|| json!("core_program_not_found"));
                assert_eq!(parameters.get("reason").cloned(), reason);
                break;
            }
        }
    }
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

/// The numbers the fake cores heard for these words of the owner's.
fn numbers_of(words: &str) -> Vec<String> {
    let numbered = NUMBERED.lock().unwrap();
    let of = numbered.iter().filter(|(_, said)| said == words);
    of.map(|(number, _)| number.clone()).collect()
}

/// Runs an application command of the interface and waits until its session opened.
async fn opens(client: &mut Client, request: &str, command: &str, arguments: Value) {
    client
        .send(json!({"kind": "application.command", "requestId": request, "command": command, "arguments": arguments}))
        .await;
    loop {
        match client.next_message().await {
            HostMessage::SessionOpenedMessage(_) => return,
            HostMessage::RequestFailedMessage(failed) => panic!("{failed:?}"),
            _ => {}
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn numbers_what_the_owner_wrote_in_the_app_and_nothing_else() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    // The first message of a new conversation, and what the owner writes in an open one.
    let start = json!({"workspaceId": "wks_call_msg_new", "instruction": "first words"});
    opens(&mut client, "req_1", "workspace.start", start).await;
    assert_eq!(
        told_with("first words", 2).await,
        [
            "asked:first words:true",
            "written:first words:ses_call_msg_new"
        ]
    );
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": "ses_call_msg_new", "text": "next words"}))
        .await;
    assert_eq!(
        told_with("next words", 2).await,
        [
            "asked:next words:true",
            "written:next words:ses_call_msg_new"
        ]
    );
    // The owner's words for another agent: one that starts with them, and one that runs already.
    let join = |words: &str| json!({"workspaceId": "wks_call_msg_join", "agentId": "agt_arin", "instruction": words});
    opens(&mut client, "req_3", "room.join", join("joining words")).await;
    opens(&mut client, "req_4", "room.join", join("more words")).await;
    for words in ["joining words", "more words"] {
        assert_eq!(
            told_with(words, 2).await,
            [
                format!("asked:{words}:true"),
                format!("written:{words}:ses_call_msg_join")
            ]
        );
    }
    let sent = ["first words", "next words", "joining words", "more words"];
    let mut numbers: Vec<_> = sent.into_iter().flat_map(numbers_of).collect();
    numbers.sort();
    numbers.dedup();
    assert_eq!(numbers.len(), 4, "each has its own");
    assert!(numbers.iter().all(|number| number.starts_with("msg_")));

    // A teammate's turn, also as a session's first, and what a command elsewhere left to send.
    let turn = |id: &str| call(id, "wks_call_msg_turn", "agt_arin", None);
    says(&calls, turn("msgturn_1")).await;
    told_with("msgturn_1", 1).await;
    says(&calls, turn("msgturn_2")).await;
    told_with("msgturn_2", 1).await;
    client
        .send(json!({"kind": "session.open", "requestId": "req_5", "workspaceId": "wks_call_msg_left"}))
        .await;
    told_with("left words", 1).await;
    conversation_with(&mut client, "ses_call_msg_left", 2).await;
    for words in ["msgturn_1", "msgturn_2", "left words"] {
        assert_eq!(numbers_of(words), Vec::<String>::new());
    }
    assert_eq!(told("left words"), ["asked:left words:true"]);
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn gives_a_joining_agent_the_images_of_the_owners_turn() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let join = |words: &str, data: &str| {
        json!({
            "workspaceId": "wks_call_msg_seen",
            "agentId": "agt_arin",
            "instruction": words,
            "images": [{"mediaType": "image/png", "data": data}],
        })
    };
    // The first starts the agent's session; the second finds it running.
    let turns = [("look at this", "iVBO"), ("and at this", "iVBP")];
    for (number, (words, data)) in turns.into_iter().enumerate() {
        let request = format!("req_{number}");
        opens(&mut client, &request, "room.join", join(words, data)).await;
        assert_eq!(told_with(words, 2).await.len(), 2);
    }
    let got = IMAGED.lock().unwrap().clone();
    let expected = turns.map(|(words, data)| {
        let session = "dec_ses_call_msg_seen".to_owned();
        (session, words.to_owned(), vec![data.to_owned()])
    });
    assert_eq!(got, expected);
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn takes_back_a_message_the_agent_never_got_and_goes_on_with_the_next() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (calls, deaf) = (Arc::clone(&core.calls), Arc::clone(&core.deaf));
    let running = Arc::clone(&core.running);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_msg_back";
    let start = json!({"workspaceId": "wks_call_msg_back", "instruction": "start"});
    opens(&mut client, "req_1", "workspace.start", start).await;
    conversation_with(&mut client, session, 2).await;
    let runs = || running.get().unwrap()().turns;
    // The core has the words and gives no bytes for them; it takes no report at first.
    deaf.store(true, std::sync::atomic::Ordering::SeqCst);
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": session, "text": "unanswered words"}))
        .await;
    let code = failure_for(&mut client, "req_2").await;
    assert_eq!(code, json!("application_timeout"), "the words go back");
    assert_eq!(runs(), Vec::<String>::new(), "nothing of it runs");
    let number = numbers_of("unanswered words").remove(0);
    for _ in 0..100 {
        let kept = std::fs::read_to_string(&layout.turns).unwrap();
        if kept.contains(&number) && kept.contains("returned") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // It stays until a core heard of it: no core offers a message again.
    tokio::time::sleep(Duration::from_millis(400)).await;
    let kept = std::fs::read_to_string(&layout.turns).unwrap();
    assert!(kept.contains(&number), "{kept}");
    let told = running.get().unwrap()().messages;
    assert_eq!(
        told.len(),
        1,
        "the next core hears of it first of all: {told:?}"
    );
    assert_eq!(told[0].id, number);
    // The next core is told, and then nothing is left to tell.
    deaf.store(false, std::sync::atomic::Ordering::SeqCst);
    says(&calls, CoreCall::Watching).await;
    let back = format!("returned:unanswered words:{session}:message_not_written");
    assert_eq!(told_with("unanswered words", 1).await, [back]);
    // Nothing is left to tell; what became of it stays for the interface to ask.
    let to_tell = || {
        let kept: Value =
            serde_json::from_str(&std::fs::read_to_string(&layout.turns).unwrap()).unwrap();
        kept["turns"].to_string()
    };
    for _ in 0..100 {
        if !to_tell().contains(&number) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!to_tell().contains(&number), "{}", to_tell());
    // What the owner sends next is another message, and its end is its own.
    client
        .send(json!({"kind": "session.send", "requestId": "req_3", "sessionId": session, "text": "words again"}))
        .await;
    assert_eq!(
        told_with("words again", 2).await[1],
        format!("written:words again:{session}")
    );
    assert_ne!(numbers_of("words again"), [number]);
    conversation_with(&mut client, session, 4).await;
    assert_eq!(runs(), Vec::<String>::new());
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn leaves_no_message_running_that_could_not_be_written() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let running = Arc::clone(&core.running);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_msg_closed";
    let start = json!({"workspaceId": "wks_call_msg_closed", "instruction": "start"});
    opens(&mut client, "req_1", "workspace.start", start).await;
    conversation_with(&mut client, session, 2).await;
    // The provider reads nothing any more.
    tokio::time::sleep(Duration::from_millis(300)).await;
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": session, "text": "unwritten words"}))
        .await;
    assert_eq!(
        failure_for(&mut client, "req_2").await,
        json!("session_ended")
    );
    assert_eq!(
        told_with("unwritten words", 2).await,
        [
            "asked:unwritten words:true".to_owned(),
            format!("returned:unwritten words:{session}:message_not_written")
        ]
    );
    assert_eq!(running.get().unwrap()().turns, Vec::<String>::new());
    let items = conversation_of(&mut client, session).await;
    assert!(!items.iter().any(|item| item.contains("unwritten")));
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stops_a_first_message_the_core_is_still_asked_for() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let running = Arc::clone(&core.running);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_msg_pending";
    let start = json!({"workspaceId": "wks_call_msg_pending", "instruction": "pending words"});
    opens(&mut client, "req_1", "workspace.start", start).await;
    assert!(heard("pending words").await);
    let pressed = std::time::Instant::now();
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_stop", "sessionId": session}))
        .await;
    let HostMessage::SessionInterruptedMessage(_) = client.next_message().await else {
        panic!("the stop is answered")
    };
    assert!(pressed.elapsed() < Duration::from_millis(3500));
    assert_eq!(
        told_with("pending words", 1).await,
        [format!(
            "returned:pending words:{session}:message_not_written"
        )]
    );
    assert_eq!(running.get().unwrap()().turns, Vec::<String>::new());
    // No reply card has the words of a first message, so the conversation keeps them.
    let items = noticed(&mut client, session, "message_not_given").await;
    assert!(items[0].contains("pending words"), "{items:?}");
    assert!(items[1].contains("message_not_given"), "{items:?}");
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_a_provider_an_older_core_cannot_stop() {
    let session = "ses_old_force_kill";
    let _ = std::fs::remove_file(force_marker(session));
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    says(
        &calls,
        call("force_old_1", "wks_old_force_kill", "agt_arin", None),
    )
    .await;
    told_with("force_old_1", 1).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let processes = forced_processes(session);
    assert_eq!(processes.len(), 2);
    let pressed = std::time::Instant::now();
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_stop", "sessionId": session}))
        .await;
    let HostMessage::SessionInterruptedMessage(_) = client.next_message().await else {
        panic!("the stop is answered")
    };
    assert!(pressed.elapsed() > Duration::from_millis(1900));
    assert!(pressed.elapsed() < Duration::from_millis(3500));
    assert!(!processes.iter().any(|process| lives(*process)));
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn gives_no_message_to_a_provider_that_is_being_ended() {
    let session = "ses_call_force_late";
    let (_, mut client, _calls, _directory, stop, serving) = forced("late").await;
    let processes = forced_processes(session);
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_stop", "sessionId": session}))
        .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    client
        .send(json!({"kind": "session.send", "requestId": "req_1", "sessionId": session, "text": "late words"}))
        .await;
    // The interface gets the words back, and opens the session again for them.
    assert_eq!(
        failure_for(&mut client, "req_1").await,
        json!("session_ended")
    );
    assert!(!lives(processes[0]));
    assert_eq!(told("late words"), Vec::<String>::new());
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn writes_the_next_message_and_not_the_one_the_owner_stopped() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_msg_next";
    let start = json!({"workspaceId": "wks_call_msg_next", "instruction": "start"});
    opens(&mut client, "req_1", "workspace.start", start).await;
    conversation_with(&mut client, session, 2).await;
    let says = |request: &str, text: &str| json!({"kind": "session.send", "requestId": request, "sessionId": session, "text": text});
    client.send(says("req_2", "words the core keeps")).await;
    // Pressed while the core is asked, however long the host took to ask it.
    assert!(
        heard("words the core keeps").await,
        "the core was never asked"
    );
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_stop", "sessionId": session}))
        .await;
    client.send(says("req_3", "the next words")).await;
    assert_eq!(
        failure_for(&mut client, "req_2").await,
        json!("application_timeout")
    );
    assert_eq!(
        told_with("the next words", 2).await[1],
        format!("written:the next words:{session}")
    );
    let items = conversation_with(&mut client, session, 4).await;
    assert!(
        !items
            .iter()
            .any(|item| item.contains("words the core keeps")),
        "{items:?}"
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keeps_a_stop_for_an_instruction_the_core_still_prepares() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_msg_restart";
    let start = |instruction: &str| json!({"workspaceId": "wks_call_msg_restart", "instruction": instruction});
    opens(&mut client, "req_1", "workspace.start", start("start")).await;
    conversation_with(&mut client, session, 2).await;
    // The core holds the next start, and the owner stops the session meanwhile, which ends.
    client
        .send(json!({"kind": "application.command", "requestId": "req_2", "command": "workspace.start", "arguments": start(HELD_START)}))
        .await;
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_stop", "sessionId": session}))
        .await;
    client
        .send(json!({"kind": "session.stop", "requestId": "req_end", "sessionId": session}))
        .await;
    let ended = || {
        EXITS
            .lock()
            .unwrap()
            .iter()
            .any(|(ended, _)| ended == session)
    };
    assert!(until_gone(10, ended).await < Duration::from_secs(10));
    // Words after the stop lift it, though no session takes them.
    client
        .send(json!({"kind": "session.send", "requestId": "req_4", "sessionId": session, "text": "words nobody takes"}))
        .await;
    assert_eq!(
        failure_for(&mut client, "req_4").await,
        json!("session_ended")
    );
    STARTS_GO_ON.store(true, std::sync::atomic::Ordering::SeqCst);
    let items = noticed(&mut client, session, "message_not_given").await;
    assert!(
        items.iter().any(|item| item.contains("message_not_given")),
        "{items:?}"
    );
    let numbered = NUMBERED.lock().unwrap().clone();
    assert!(
        !numbered.iter().any(|(_, words)| words == HELD_START),
        "the core never heard of it: {numbered:?}"
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keeps_a_stop_for_a_waiting_message_once_later_words_lift_it() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_msg_waits";
    let start = json!({"workspaceId": "wks_call_msg_waits", "instruction": "start"});
    opens(&mut client, "req_1", "workspace.start", start).await;
    conversation_with(&mut client, session, 2).await;
    let says = |request: &str, text: &str| json!({"kind": "session.send", "requestId": request, "sessionId": session, "text": text});
    // The turn ends, and the core holds the read after it: what the owner writes next waits.
    client.send(says("req_2", "held words")).await;
    let holds = format!("read_{session}");
    assert_eq!(told_with(&holds, 1).await.len(), 1);
    client.send(says("req_3", "waiting words")).await;
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_stop", "sessionId": session}))
        .await;
    client.send(says("req_4", "words after the stop")).await;
    // The connection takes its messages in order, so the next words lifted the stop once this is
    // answered.
    client
        .send(json!({"kind": "application.command", "requestId": "req_5", "command": "agent.list", "arguments": {}}))
        .await;
    assert_eq!(
        failure_for(&mut client, "req_5").await,
        json!("application_unavailable")
    );
    READS_GO_ON.lock().unwrap().push(format!("dec_{session}"));
    let waited = loop {
        match client.next_message().await {
            HostMessage::RequestFailedMessage(failed) if failed.request_id.as_str() == "req_3" => {
                break serde_json::to_value(failed.code).unwrap();
            }
            HostMessage::SessionSentMessage(sent) if sent.request_id.as_str() == "req_3" => {
                break json!("sent");
            }
            _ => {}
        }
    };
    assert_eq!(waited, json!("application_timeout"));
    assert_eq!(
        told_with("words after the stop", 2).await[1],
        format!("written:words after the stop:{session}")
    );
    let numbered = NUMBERED.lock().unwrap().clone();
    assert!(
        !numbered.iter().any(|(_, words)| words == "waiting words"),
        "the core never heard of it: {numbered:?}"
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

/// Waits until `gone` is, for at most `seconds`, and answers how long it took.
async fn until_gone(seconds: u64, gone: impl Fn() -> bool) -> Duration {
    let started = std::time::Instant::now();
    while !gone() && started.elapsed() < Duration::from_secs(seconds) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    started.elapsed()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_what_a_provider_started_when_its_session_stops() {
    let mut other = std::process::Command::new("/bin/sleep")
        .arg("30")
        .spawn()
        .unwrap();
    let (session, mut client, _calls, _directory, stop, serving) = forced("ends").await;
    let processes = forced_processes(&session);
    assert_eq!(processes.len(), 2);
    assert!(processes.iter().all(|process| lives(*process)));
    client
        .send(json!({"kind": "session.stop", "requestId": "req_stop", "sessionId": session}))
        .await;
    // Asked with SIGTERM, both end at once, long before they would be killed.
    let took = until_gone(6, || !processes.iter().any(|process| lives(*process))).await;
    assert!(took < Duration::from_secs(2), "{took:?}");
    assert!(lives(other.id()), "another agent's or the owner's process");
    let items = conversation_of(&mut client, &session).await;
    assert!(
        !items.iter().any(|item| item.contains("stopped_work_left")),
        "{items:?}"
    );
    other.kill().unwrap();
    other.wait().unwrap();
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn kills_what_a_provider_started_once_its_time_to_end_is_up() {
    let (session, mut client, _calls, _directory, stop, serving) = forced("ignores").await;
    let processes = forced_processes(&session);
    assert_eq!(processes.len(), 2);
    client
        .send(json!({"kind": "session.stop", "requestId": "req_stop", "sessionId": session}))
        .await;
    let took = until_gone(12, || !processes.iter().any(|process| lives(*process))).await;
    assert!(
        took > Duration::from_millis(7500),
        "{took:?}: it has eight seconds to end"
    );
    assert!(
        took < Duration::from_secs(10),
        "{took:?}: a mode switch waits ten"
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn holds_its_lock_without_a_socket_until_its_sessions_ended() {
    let (session, _client, _calls, directory, stop, serving) = forced("lingers").await;
    let processes = forced_processes(&session);
    let layout = Layout::at(directory.path().join("host"));
    stop.send(()).unwrap();
    until_gone(2, || !layout.socket.exists()).await;
    assert!(
        !layout.socket.exists(),
        "nobody reaches a session host that is ending"
    );
    // A session host started now finds the lock held and exits, so the shell waits for the lock
    // before it starts one (`host_link::wait_while_ending`).
    let meanwhile = run(&layout, FakeCore::default(), identity(), async {}).await;
    assert!(matches!(meanwhile, Err(ServeError::AlreadyRunning)));
    assert!(
        processes.iter().any(|process| lives(*process)),
        "still ending"
    );
    serving.await.unwrap().unwrap();
    assert!(!processes.iter().any(|process| lives(*process)));
    let next = run(&layout, FakeCore::default(), identity(), async {}).await;
    assert!(next.is_ok(), "{next:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn lists_what_outlives_a_stopped_session_and_never_ends_it() {
    let (session, mut client, _calls, _directory, stop, serving) = forced("spares").await;
    let processes = forced_processes(&session);
    assert_eq!(processes.len(), 3);
    client
        .send(json!({"kind": "session.stop", "requestId": "req_stop", "sessionId": session}))
        .await;
    until_gone(6, || !lives(processes[0]) && !lives(processes[1])).await;
    assert!(!lives(processes[0]) && !lives(processes[1]));
    let items = noticed(&mut client, &session, "stopped_work_left").await;
    assert!(
        items.iter().any(|item| item.contains("stopped_work_left")),
        "{items:?}"
    );
    assert!(
        lives(processes[2]),
        "what Lervo runs behind a session serves other agents too"
    );
    let _ = std::process::Command::new("/bin/kill")
        .arg(processes[2].to_string())
        .status();
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_what_a_provider_left_when_it_quit_by_itself() {
    let (session, mut client, _calls, _directory, stop, serving) = forced("quits").await;
    let processes = forced_processes(&session);
    assert_eq!(processes.len(), 3);
    // Its parent is gone, and its group still says whose it is.
    until_gone(6, || !lives(processes[1])).await;
    assert!(!lives(processes[1]));
    assert!(lives(processes[2]), "Lervo's own");
    let items = noticed(&mut client, &session, "stopped_work_left").await;
    assert!(
        items.iter().any(|item| item.contains("stopped_work_left")),
        "{items:?}"
    );
    let _ = std::process::Command::new("/bin/kill")
        .arg(processes[2].to_string())
        .status();
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_a_command_of_its_own_group_after_its_provider_quit() {
    let (session, mut client, _calls, _directory, stop, serving) = forced("detaches").await;
    let processes = forced_processes(&session);
    assert_eq!(processes.len(), 2);
    let gone = until_gone(8, || !lives(processes[1])).await;
    assert!(!lives(processes[0]) && !lives(processes[1]), "{gone:?}");
    // Its turn had finished, so what it started was known.
    let items = conversation_of(&mut client, &session).await;
    assert!(
        !items.iter().any(|item| item.contains("stopped_work_left")),
        "{items:?}"
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_every_provider_with_what_it_started_when_the_session_host_exits() {
    let (session, _client, _calls, _directory, stop, serving) = forced("leaves").await;
    let processes = forced_processes(&session);
    assert_eq!(processes.len(), 2);
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
    // Nothing is left to end once the session host returned.
    assert!(!processes.iter().any(|process| lives(*process)));
}

/// A command of an agent's, for the tests that end a provider; no test by itself.
#[test]
#[ignore = "another test starts it"]
fn runs_as_a_command() {
    std::thread::sleep(Duration::from_secs(30));
}

/// A line the core says for a conversation.
fn line(session: &str, code: &str) -> CoreCall {
    CoreCall::Notice(ConversationNotice {
        session: session.to_owned(),
        code: code.to_owned(),
        parameters: std::collections::BTreeMap::from([(
            "text".to_owned(),
            NoticeValue::Text(format!("words of {code}")),
        )]),
        created_at_ms: 7,
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shows_a_line_the_core_says_at_once_and_keeps_one_for_a_conversation_that_rests() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_msg_said";
    // Its conversation does not run, and this session host is gone before it does.
    says(&calls, line(session, "work_message_unsure")).await;
    keeps_a_line(&layout, "work_message_unsure").await;
    drop(client);
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    client = Client::connect(&layout).await;
    let start = json!({"workspaceId": "wks_call_msg_said", "instruction": "start"});
    opens(&mut client, "req_1", "workspace.start", start).await;
    let items = noticed(&mut client, session, "work_message_unsure").await;
    let shown = items.iter().find(|item| item.contains("unsure")).unwrap();
    assert!(
        shown.contains("words of work_message_unsure") && shown.contains("Milliseconds(7)"),
        "{shown}"
    );
    // Nothing writes there, and the line shows.
    says(&calls, line(session, "work_stop_unsaved")).await;
    let items = noticed(&mut client, session, "work_stop_unsaved").await;
    assert!(
        items.iter().any(|item| item.contains("work_stop_unsaved")),
        "{items:?}"
    );
    let kept = std::fs::read_to_string(&layout.turns).unwrap();
    assert!(kept.contains(r#""notices":[]"#), "shown once: {kept}");
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

/// Waits until the session host keeps the line `code` on disk.
async fn keeps_a_line(layout: &Layout, code: &str) {
    for _ in 0..100 {
        let kept = std::fs::read_to_string(&layout.turns).unwrap_or_default();
        if kept.contains(code) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("{code} was not kept");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn holds_a_session_before_it_reports_the_sessions_first_status() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let calls = Arc::clone(&core.calls);
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let session = "ses_call_msg_heard";
    // A line kept for the conversation makes its start write to the disk before it answers.
    says(&calls, line(session, "work_message_unsure")).await;
    keeps_a_line(&layout, "work_message_unsure").await;
    let mut watcher = Client::connect(&layout).await;
    watcher.send(json!({"kind": "sessions.watch"})).await;
    let mut opener = Client::connect(&layout).await;
    let start = json!({"workspaceId": "wks_call_msg_heard", "instruction": "start"});
    opener
        .send(json!({
            "kind": "application.command", "requestId": "req_1",
            "command": "workspace.start", "arguments": start,
        }))
        .await;
    while !matches!(
        watcher.next_message().await,
        HostMessage::SessionStatusMessage(status) if status.session_id.as_str() == session
    ) {}
    // An interface that hears of the session attaches at once, and is not told that none runs.
    watcher
        .send(json!({
            "kind": "session.attach", "requestId": "req_2",
            "sessionId": session, "afterSequence": 0,
        }))
        .await;
    watcher
        .send(json!({
            "kind": "conversation.range", "requestId": "req_3",
            "sessionId": session, "direction": "before", "limit": 50,
        }))
        .await;
    loop {
        match watcher.next_message().await {
            HostMessage::RequestFailedMessage(failed) => panic!("refused: {failed:?}"),
            HostMessage::ConversationPageMessage(page) => {
                assert_ne!(page.stored, Some(true));
                break;
            }
            _ => {}
        }
    }
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

fn now_ms() -> u64 {
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    since.map_or(0, |since| {
        u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reads_the_whole_of_a_message_the_core_keeps() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let read = |request: &str, id: &str| json!({"kind": "message.read", "requestId": request, "messageId": id});
    client
        .send(read("req_1", "msg_0123456789abcdef01234567"))
        .await;
    loop {
        if let HostMessage::MessageTextMessage(text) = client.next_message().await {
            assert_eq!(text.request_id.as_str(), "req_1");
            assert_eq!(text.text.as_str(), "The whole message.");
            break;
        }
    }
    client
        .send(read("req_2", "msg_ffffffffffffffffffffffff"))
        .await;
    assert_eq!(
        failure_for(&mut client, "req_2").await,
        json!("application_failed")
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ends_no_resting_agent_whose_message_the_core_is_slow_over() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_msg_rests";
    let start = json!({"workspaceId": "wks_call_msg_rests", "instruction": "start"});
    opens(&mut client, "req_1", "workspace.start", start).await;
    conversation_with(&mut client, session, 2).await;
    // The agent rests, and the core takes longer over the message than a stop may.
    client
        .send(json!({"kind": "session.send", "requestId": "req_2", "sessionId": session, "text": "slower words"}))
        .await;
    // A stop before the core is asked finds the agent resting; the message is then refused before
    // the core hears it, so nothing is reported.
    assert!(heard("slower words").await, "the core was never asked");
    tokio::time::sleep(Duration::from_millis(200)).await;
    let pressed = std::time::Instant::now();
    client
        .send(json!({"kind": "session.interrupt", "requestId": "req_stop", "sessionId": session}))
        .await;
    loop {
        match client.next_message().await {
            HostMessage::SessionInterruptedMessage(_) => break,
            HostMessage::RequestFailedMessage(failed)
                if failed.request_id.as_str() == "req_stop" =>
            {
                panic!("{failed:?}")
            }
            _ => {}
        }
    }
    assert!(
        pressed.elapsed() < Duration::from_millis(1500),
        "{:?}",
        pressed.elapsed()
    );
    // The core was never waited for, so its answer wrote nothing.
    assert_eq!(
        told_with("slower words", 1).await,
        [format!(
            "returned:slower words:{session}:message_not_written"
        )]
    );
    // The agent still runs, and takes the next message.
    tokio::time::sleep(Duration::from_secs(3)).await;
    client
        .send(json!({"kind": "session.send", "requestId": "req_3", "sessionId": session, "text": "after the stop"}))
        .await;
    let items = noticed(&mut client, session, "agent:after the stop").await;
    assert!(
        items.contains(&"agent:after the stop".to_owned()),
        "{items:?}"
    );
    assert!(
        !items.iter().any(|item| item.contains("stopped_")),
        "{items:?}"
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn says_that_it_stopped_a_provider_whose_output_closes_when_it_is_ended() {
    let (session, mut client, _calls, _directory, stop, serving) = forced("bare").await;
    let processes = forced_processes(&session);
    assert_eq!(processes.len(), 1);
    press_stop(&mut client, &session, || !lives(processes[0])).await;
    let items = noticed(&mut client, &session, "turn_stopped").await;
    assert!(
        items.iter().any(|item| item.contains("turn_stopped")),
        "{items:?}"
    );
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

/// What the session host answers of the message with this number.
async fn checked(client: &mut Client, request: &str, number: &str) -> String {
    client
        .send(json!({"kind": "message.check", "requestId": request, "messageId": number}))
        .await;
    loop {
        if let HostMessage::MessageCheckedMessage(checked) = client.next_message().await
            && checked.request_id.as_str() == request
        {
            return serde_json::to_value(checked.outcome)
                .unwrap()
                .as_str()
                .unwrap()
                .to_owned();
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn says_after_a_restart_what_became_of_a_message_the_interface_numbered() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_msg_checked";
    let start = json!({"workspaceId": "wks_call_msg_checked", "instruction": "start"});
    opens(&mut client, "req_1", "workspace.start", start).await;
    conversation_with(&mut client, session, 2).await;
    let (given, back) = (
        "msg_0000000000000000000000a1",
        "msg_0000000000000000000000b2",
    );
    let says = |request: &str, text: &str, number: &str| json!({"kind": "session.send", "requestId": request, "sessionId": session, "text": text, "messageId": number});
    client.send(says("req_2", "given words", given)).await;
    told_with("given words", 2).await;
    client
        .send(says("req_3", "words that come back", back))
        .await;
    failure_for(&mut client, "req_3").await;
    // The core heard of both, and the session host still knows, also once it started again.
    assert_eq!(numbers_of("given words"), [given]);
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
    let (layout, stop, serving) =
        started_with(directory.path().join("host"), FakeCore::default()).await;
    let mut client = Client::connect(&layout).await;
    assert_eq!(checked(&mut client, "req_4", given).await, "written");
    assert_eq!(checked(&mut client, "req_5", back).await, "returned");
    let never = "msg_0000000000000000000000c3";
    assert_eq!(checked(&mut client, "req_6", never).await, "absent");
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}

/// A message that waits behind another is on its way since it arrived, though its session has not
/// got to it: called absent, it would come back to the card and reach its agent as well.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn knows_a_message_from_its_arrival_while_the_one_before_it_is_given() {
    let directory = tempfile::tempdir().unwrap();
    let core = FakeCore::default();
    let (layout, stop, serving) = started_with(directory.path().join("host"), core).await;
    let mut client = Client::connect(&layout).await;
    let session = "ses_call_msg_behind";
    let start = json!({"workspaceId": "wks_call_msg_behind", "instruction": "start"});
    opens(&mut client, "req_1", "workspace.start", start).await;
    conversation_with(&mut client, session, 2).await;
    let (given, back) = (
        "msg_0000000000000000000000d1",
        "msg_0000000000000000000000d2",
    );
    let says = |request: &str, text: &str, number: &str| json!({"kind": "session.send", "requestId": request, "sessionId": session, "text": text, "messageId": number});
    client
        .send(says(
            "req_2",
            "slower words",
            "msg_0000000000000000000000d0",
        ))
        .await;
    client.send(says("req_3", "words behind", given)).await;
    client.send(says("req_4", "", back)).await;
    // The app that sent them ended, and the one that opened after it asks.
    drop(client);
    let mut client = Client::connect(&layout).await;
    assert_eq!(checked(&mut client, "req_5", given).await, "written");
    assert_eq!(numbers_of("words behind"), [given]);
    assert_eq!(checked(&mut client, "req_6", back).await, "returned");
    stop.send(()).unwrap();
    serving.await.unwrap().unwrap();
}
