//! The session host's ports to the Lervo core (ADR-0613, "The Lervo core does the work").
//!
//! The core prepares launches, runs application commands, and decodes provider streams. The
//! core-link adapter implements these ports over the resident Lervo process; `Disconnected`
//! answers every request with `application_unavailable`.

use std::collections::BTreeMap;
use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;

use crate::status::SessionEvent;
use crate::transcript::Input;
use serde_json::{Map, Value};

/// How the user sees a session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConversationMode {
    Native,
    Cli,
}

impl ConversationMode {
    /// The mode's name across Lervo: the core's launch descriptors use it.
    pub fn code(self) -> &'static str {
        match self {
            Self::Native => "native",
            Self::Cli => "cli",
        }
    }
}

/// A provider process the core prepared for a session.
#[derive(Clone, Debug)]
pub struct Launch {
    pub session_id: String,
    pub workspace_id: String,
    pub mode: ConversationMode,
    /// The provider whose adapter decodes the native conversation.
    pub provider: String,
    pub program: String,
    pub arguments: Vec<String>,
    pub environment: Vec<(String, String)>,
    pub working_directory: PathBuf,
    /// Text to send through the stream decoder once the process runs, such as the instruction.
    pub initial_input: Option<String>,
    /// Images sent with the initial input, such as those pasted with the instruction. The session
    /// host takes them from `workspace.start`'s arguments; the core never sees them.
    pub initial_images: Vec<SentImage>,
    /// Variables of the session host's own environment the process must not inherit, such as an
    /// enclosing agent session's markers.
    pub environment_remove: Vec<String>,
    /// Whether the core can read this session's provider transcript (`Core::transcript`).
    pub transcript: bool,
}

/// A page of a provider's own transcript: complete items, oldest first.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TranscriptPage {
    /// Each a complete `Input::Item`.
    pub items: Vec<Input>,
    /// Whether the transcript ended with this page.
    pub complete: bool,
}

impl TranscriptPage {
    /// The page of a transcript that holds nothing.
    pub fn empty() -> Self {
        Self {
            items: Vec::new(),
            complete: true,
        }
    }
}

/// What went wrong, in the session host's terms.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FailureCode {
    WorkspaceStartFailed,
    WorkspaceNotFound,
    LaunchIntentInvalid,
    ProviderCliUnavailable,
    ProviderLoginUnavailable,
    ConversationModeUnsupported,
    /// The resident process answered with a failure the session host has no name for.
    ApplicationFailed,
    /// The resident process is not running or not reachable.
    ApplicationUnavailable,
    /// The resident process did not answer in time.
    ApplicationTimeout,
    /// The provider or the running core cannot stop a turn and keep the session.
    InterruptUnsupported,
    /// The provider or the running core cannot carry images in a message.
    ImagesUnsupported,
    /// The question no longer waits for choices: it was answered, the person replied in a
    /// message, its turn ended, or the session cannot answer questions this way.
    QuestionNotOpen,
}

/// A failure that the session host reports with `request.failed`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub code: FailureCode,
    /// The core's own code, kept for diagnosis.
    pub core_code: Option<String>,
    /// The failed stage of `workspace.start`.
    pub stage: Option<String>,
    /// Why the session host itself refused or rejected the request, such as
    /// `command_unsupported` or `result_invalid`.
    pub reason: Option<&'static str>,
}

impl Failure {
    pub fn new(code: FailureCode) -> Self {
        Self {
            code,
            core_code: None,
            stage: None,
            reason: None,
        }
    }

    /// The same failure, with the session host's reason for it.
    #[must_use]
    pub fn because(mut self, reason: &'static str) -> Self {
        self.reason = Some(reason);
        self
    }
}

/// The result of an application command. A command that starts work also returns its launch.
#[derive(Clone, Debug, Default)]
pub struct CommandOutcome {
    pub result: Map<String, Value>,
    pub launch: Option<Launch>,
}

/// What a provider adapter decoded from a structured stream.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Decoded {
    /// The turn started, the agent asked the user, or the turn finished.
    Status(SessionEvent),
    /// A conversation item, or text for the streaming one.
    Conversation(Input),
    /// A turn for another agent of the conversation, which the session host gives it.
    Delivery(RoomDelivery),
}

/// `room.join`'s argument that names the sessions the session host runs. The core knows which
/// sessions an agent has in a conversation, and only the session host knows which of them run, so
/// with it the core continues the agent's running session instead of starting a second one
/// beside it (Lervo ADE rooms, "The core link and the session host").
pub const RUNNING_SESSIONS: &str = "runningSessionIds";

/// A turn for another agent of the conversation (Lervo ADE rooms, "The core link and the session
/// host"). The session host gives it to the agent's session, joining the agent first through
/// `room.join` when it has none, and after the session's running turn.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RoomDelivery {
    pub delivery_id: String,
    pub workspace_id: String,
    pub agent_id: String,
    /// The agent's session in the conversation; none when the agent joins with this turn.
    pub session_id: Option<String>,
    /// The session whose turn set the delivery off, which shows a delivery that failed.
    pub source_session_id: Option<String>,
    pub text: String,
}

/// What a core adapter reports for the session host's diagnostics log (session-host protocol,
/// "Privacy and failure"). A report holds identifiers, counts, and codes, never conversation
/// text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CoreReport {
    /// A stream decoder opened without the session's ID, or without routing its conversation's
    /// mentions. Until it is routed, the turns it decodes deliver nothing to another agent, and a
    /// turn delivered to it shows as the user's message.
    DecoderUnrouted {
        session_id: String,
        /// Which start of the core's process the decoder opened on, counting from 1.
        generation: u64,
        /// Whether that process heard the session's ID, so it records the session's usage.
        named: bool,
        /// Why, as a code: what the process did not advertise, or that it could not be asked.
        reason: &'static str,
    },
    /// A decoder that was reported unrouted is named to a process that routes. The core routes
    /// it once it has loaded the decoder's conversation, shortly after.
    DecoderRerouted {
        session_id: String,
        /// The process the decoder is routed on.
        generation: u64,
    },
    /// The core's own process ended.
    CoreExited {
        /// The process's ID on this host, when the system gave one.
        pid: Option<u32>,
        /// Which start of the core's process it was, counting from 1.
        generation: u64,
        /// The code it exited with, or none when a signal ended it or its end was not observed.
        exit_code: Option<i32>,
        /// The signal that ended it, on a system that has signals.
        signal: Option<i32>,
        /// How long it ran, in milliseconds.
        uptime_ms: u64,
        /// The requests that waited for its answer and failed with it.
        in_flight: u64,
        /// Why it ended, as a code: on its own, let go by the session host, or killed.
        cause: &'static str,
    },
}

/// Where a core adapter sends its reports. It must not block: the adapter calls it while it
/// serves a session.
pub type CoreReports = Arc<dyn Fn(CoreReport) + Send + Sync>;

/// Where a core adapter sends what its own process writes to standard error: the generation of
/// the process and a chunk of bytes, in order for one process. The bytes may hold file paths and
/// whatever else the process chose to say, so they are kept for diagnosis and never shown in an
/// interface. It must not block.
pub type CoreErrors = Arc<dyn Fn(u64, &[u8]) + Send + Sync>;

/// An image the user sent with a message: its media type and its bytes as Base64, as the
/// protocol checked them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SentImage {
    pub media_type: String,
    pub data: String,
}

/// Translates between the session host and one provider's structured stream. Provider formats
/// stay behind this port, so the session host never branches on a provider (invariant 2).
pub trait StreamDecoder: Send + 'static {
    /// Encodes the user's text for the provider's standard input, with what to show for it.
    fn send(&mut self, text: &str) -> impl Future<Output = (Vec<u8>, Vec<Decoded>)> + Send;

    /// Encodes a delivered turn, so the core shows it as its sender's message rather than the
    /// user's. A decoder whose core does not route deliveries sends it as the user's text.
    fn send_delivery(
        &mut self,
        text: &str,
        _delivery_id: &str,
    ) -> impl Future<Output = (Vec<u8>, Vec<Decoded>)> + Send {
        self.send(text)
    }

    /// Decodes a chunk of standard output. Chunks split anywhere, so the decoder keeps partial
    /// records until their end arrives.
    fn output(&mut self, bytes: &[u8]) -> impl Future<Output = Vec<Decoded>> + Send;

    /// Encodes the user's text and images for the provider's standard input, with what to show
    /// for them. A decoder that cannot carry images fails with `ImagesUnsupported`.
    fn send_with_images(
        &mut self,
        _text: &str,
        _images: &[SentImage],
    ) -> impl Future<Output = Result<(Vec<u8>, Vec<Decoded>), Failure>> + Send {
        std::future::ready(Err(Failure::new(FailureCode::ImagesUnsupported)))
    }

    /// Encodes the request that stops the provider's running turn and keeps its session, with
    /// what to show for it. The bytes are empty when no turn is running. A decoder that cannot
    /// stop a turn fails with `InterruptUnsupported`.
    fn interrupt(
        &mut self,
    ) -> impl Future<Output = Result<(Vec<u8>, Vec<Decoded>), Failure>> + Send {
        std::future::ready(Err(Failure::new(FailureCode::InterruptUnsupported)))
    }

    /// Encodes the person's answers to the agent's question with choices (`question` is its
    /// `choices.requestId`), each by its question's text, with what to show for them. A question
    /// that no longer waits, or a decoder that cannot answer, fails with `QuestionNotOpen`.
    fn answer(
        &mut self,
        _question: &str,
        _answers: &BTreeMap<String, String>,
    ) -> impl Future<Output = Result<(Vec<u8>, Vec<Decoded>), Failure>> + Send {
        std::future::ready(Err(Failure::new(FailureCode::QuestionNotOpen)))
    }

    /// The bytes the decoder answered the provider with on its own while decoding output, such
    /// as allowing a tool; the session writes them at once. Empty when there are none.
    fn take_replies(&mut self) -> Vec<u8> {
        Vec::new()
    }
}

/// A list the interface shows that may differ from the core's last answer, because the CLI,
/// another session, or Lervo itself changed what the answer reads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ListChange {
    /// The conversations and the projects.
    Workspaces,
    /// One project's agents and the roles it can hire, or every project's when none is named.
    Agents(Option<String>),
}

/// Where a core reports list changes. It is called from the core's own task, so it must not
/// block.
pub type ChangeSink = Box<dyn Fn(ListChange) + Send + Sync>;

/// What the session host asks of the Lervo core.
pub trait Core: Send + Sync + 'static {
    /// The decoder for native sessions.
    type Decoder: StreamDecoder;

    /// The decoder for the provider of `launch`.
    fn decoder(&self, launch: &Launch) -> Self::Decoder;

    /// Prepares the agent session of an existing workspace (`session.open`), in `mode` when the
    /// interface asks for one and otherwise in the workspace's last mode.
    fn open(
        &self,
        workspace_id: &str,
        mode: Option<ConversationMode>,
    ) -> impl Future<Output = Result<Launch, Failure>> + Send;

    /// Runs an application command such as `workspace.start` (`application.command`).
    fn command(
        &self,
        command: &str,
        arguments: Map<String, Value>,
    ) -> impl Future<Output = Result<CommandOutcome, Failure>> + Send;

    /// A page of the provider's own transcript of the workspace's session, for a launch the core
    /// marked `transcript`. A core that reads no transcripts answers an empty, complete page.
    fn transcript(
        &self,
        _workspace_id: &str,
        _offset: u64,
        _limit: u64,
    ) -> impl Future<Output = Result<TranscriptPage, Failure>> + Send {
        async { Ok(TranscriptPage::empty()) }
    }

    /// Reports that a hosted session's process ended (`session.exited`), with its exit code or
    /// none after a signal, so the core can record an end the provider's own hook did not. A core
    /// that does not take the report ignores it.
    fn session_exited(
        &self,
        _session_id: &str,
        _exit_code: Option<u8>,
    ) -> impl Future<Output = ()> + Send {
        async {}
    }

    /// Moves new work to the executable installed now, when a CLI upgrade changed it, and
    /// answers whether the core still takes new work on an outdated one, because the installed
    /// one could not start, so the interface can offer a restart. A core that runs no such
    /// process never is outdated.
    fn follow_install(&self) -> impl Future<Output = bool> + Send {
        async { false }
    }

    /// Names where the core sends what the diagnostics log keeps about it, such as a stream
    /// decoder that opened unrouted. A core with nothing to report ignores it.
    fn report_to(&self, _reports: CoreReports) {}

    /// Names where the core's own process sends its standard error, which is discarded
    /// otherwise. A core that runs no process ignores it.
    fn errors_to(&self, _errors: CoreErrors) {}

    /// Takes the place to report each list that changes outside the session host, and every
    /// list once whenever the core starts or stops watching, since a change in between went
    /// unseen. A core that watches nothing never calls it.
    fn report_changes(&self, _sink: ChangeSink) {}
}

/// The core is not connected.
#[derive(Clone, Copy, Debug, Default)]
pub struct Disconnected;

impl Core for Disconnected {
    type Decoder = Disconnected;

    fn decoder(&self, _launch: &Launch) -> Self::Decoder {
        Self
    }

    async fn open(
        &self,
        _workspace_id: &str,
        _mode: Option<ConversationMode>,
    ) -> Result<Launch, Failure> {
        Err(Failure::new(FailureCode::ApplicationUnavailable))
    }

    async fn command(
        &self,
        _command: &str,
        _arguments: Map<String, Value>,
    ) -> Result<CommandOutcome, Failure> {
        Err(Failure::new(FailureCode::ApplicationUnavailable))
    }
}

impl StreamDecoder for Disconnected {
    async fn send(&mut self, _text: &str) -> (Vec<u8>, Vec<Decoded>) {
        (Vec::new(), Vec::new())
    }

    async fn output(&mut self, _bytes: &[u8]) -> Vec<Decoded> {
        Vec::new()
    }
}
