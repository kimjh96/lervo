//! The session host's ports to the Lervo core (ADR-0613, "The Lervo core does the work").
//!
//! The core prepares launches, runs application commands, and decodes provider streams. The
//! core-link adapter implements these ports over the resident Lervo process; `Disconnected`
//! answers every request with `application_unavailable`.

use std::collections::BTreeMap;
use std::future::Future;
use std::path::PathBuf;

pub use crate::deliveries::{
    CallSink, CoreCall, DeliveredTurn, RUNNING_SESSIONS, RoomDelivery, Running, RunningTurns,
    StopHeard, TurnOutcome, TurnReport,
};
use crate::signals::{BackgroundCounts, BackgroundTask, TurnActivity};
use crate::status::SessionEvent;
use crate::transcript::Input;
use serde_json::{Map, Value};

mod reports;
pub use reports::{CoreErrors, CoreReport, CoreReports};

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
    /// What the turn does now between its items, when it changed.
    Activity(TurnActivity),
    /// Every task the provider runs in the background, when the list changed.
    Background(Vec<BackgroundTask>),
    /// The decoder's state may no longer follow the provider's: it opened again on a resident
    /// process that knows nothing of the last one's, or output failed to decode. `lost` says
    /// output may have been lost, as a partial line is when the resident process restarts.
    Reset { lost: bool },
}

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
    ) -> impl Future<Output = DeliveredTurn> + Send {
        let encoded = self.send(text);
        async move {
            let (bytes, decoded) = encoded.await;
            DeliveredTurn::Encoded(bytes, decoded)
        }
    }

    /// Decodes a chunk of standard output. Chunks split anywhere, so the decoder keeps partial
    /// records until their end arrives.
    fn output(&mut self, bytes: &[u8]) -> impl Future<Output = Vec<Decoded>> + Send;

    /// Encodes the owner's message, which `_message_id` numbers for the core (core link, "Turns
    /// the core starts"), with what to show for it. It fails when the core gave nothing to write.
    /// A decoder that cannot carry images fails with `ImagesUnsupported`.
    fn send_message(
        &mut self,
        text: &str,
        images: &[SentImage],
        _message_id: &str,
    ) -> impl Future<Output = Result<(Vec<u8>, Vec<Decoded>), Failure>> + Send {
        let encoded = images.is_empty().then(|| self.send(text));
        async move {
            match encoded {
                Some(encoded) => Ok(encoded.await),
                None => Err(Failure::new(FailureCode::ImagesUnsupported)),
            }
        }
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

    /// Whether the core takes back a delivered turn that reached no provider. One that does not
    /// would lose it.
    fn takes_returns(&self) -> bool {
        false
    }

    /// The bytes that stop the provider's running turn, whichever it is, once the core gave them.
    /// With them a stop needs no answer of the core.
    fn stop_input(&self) -> Option<Vec<u8>> {
        None
    }

    /// The bytes the decoder answered the provider with on its own while decoding output, such
    /// as allowing a tool; the session writes them at once. Empty when there are none.
    fn take_replies(&mut self) -> Vec<u8> {
        Vec::new()
    }

    /// Ends the decoder once its session's process has ended, so the core forgets it and the
    /// turn it followed. Answers the ID the core knew the decoder by, which the session's exit
    /// report names, or `None` when the core never opened it.
    fn close(&mut self) -> impl Future<Output = Option<String>> + Send {
        async { None }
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
    /// that does not take the report ignores it. `decoder_id` is the decoder of the run that
    /// ended, as `StreamDecoder::close` answered it: one session runs again under a new decoder,
    /// so the ID says which run the report is about. `background` counts the work the provider
    /// still ran by kind, when its decoder ever reported it.
    fn session_exited(
        &self,
        _session_id: &str,
        _exit_code: Option<u8>,
        _decoder_id: Option<&str>,
        _background: Option<BackgroundCounts>,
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

    /// Takes the place to send the turns that start while no session writes, and what tells
    /// which turns run. A core that sends none never calls either.
    fn report_calls(&self, _sink: CallSink, _running: RunningTurns) {}

    /// Reaches the core without a request to make, so work it holds starts again after a restart
    /// even while no window is open.
    fn wake(&self) {}

    /// Reports what became of a delivered turn, or of a message of the owner's. False when the
    /// core did not take the report, so it is made again once the core watches. The first poll
    /// sends it or finds that no core takes it, so what is asked of the core next comes after it.
    fn report_turn(&self, _report: &TurnReport) -> impl Future<Output = bool> + Send {
        async { true }
    }

    /// Whether the core takes back a delivered turn that reached no provider. One that does not
    /// would lose it.
    fn takes_returns(&self) -> bool {
        false
    }

    /// Tells the core that the owner pressed Stop in the session, whether or not a turn runs. The
    /// first poll sends it or finds that no core runs, so what is asked of the core next comes
    /// after it.
    fn owner_stopped(&self, _session_id: &str) -> impl Future<Output = StopHeard> + Send {
        async { StopHeard::Saved }
    }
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
