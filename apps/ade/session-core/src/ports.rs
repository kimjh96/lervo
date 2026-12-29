//! The session host's ports to the Lervo core (ADR-0613, "The Lervo core does the work").
//!
//! The core prepares launches, runs application commands, and decodes provider streams. The
//! core-link adapter implements these ports over the resident Lervo process; `Disconnected`
//! answers every request with `application_unavailable`.

use std::future::Future;
use std::path::PathBuf;

pub use crate::deliveries::{
    CLAIMED_SESSIONS, CallSink, ConversationNotice, CoreCall, DeliveredTurn, RENEWS_SESSION,
    ROOM_JOIN, RUNNING_SESSIONS, RoomDelivery, Running, RunningTurns, StopHeard, TurnOutcome,
    TurnReport,
};
use crate::signals::{BackgroundCounts, BackgroundTask, TurnActivity};
use crate::status::SessionEvent;
use crate::transcript::Input;
use serde_json::{Map, Value};

mod decoder;
mod reports;
pub use decoder::{CarriedDecoder, OwnerMessage, StreamDecoder};
pub use reports::{CommandOutgrew, CoreErrors, CoreReport, CoreReports};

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
    /// host takes them from `workspace.start` or `room.join`; the core never sees them.
    pub initial_images: Vec<SentImage>,
    /// Variables of the session host's own environment the process must not inherit, such as an
    /// enclosing agent session's markers.
    pub environment_remove: Vec<String>,
    /// Whether the core can read this session's provider transcript (`Core::transcript`).
    pub transcript: bool,
    /// The lane's earlier session that this new session continues, because the earlier one's
    /// provider record reached its bound (ADR-0821). The session host carries that session's
    /// conversation index to this one.
    pub continues: Option<String>,
}

/// A page of a provider's own transcript: complete items, oldest first.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TranscriptPage {
    /// Each a complete `Input::Item`.
    pub items: Vec<Input>,
    /// Whether the transcript ended with this page.
    pub complete: bool,
    /// On a read's last page, the point a later read may start after (ADR-0824).
    pub resume: Option<TranscriptMark>,
    /// The read's `after` no longer names a point of the transcript, or the core cannot read from
    /// one: the page is empty and complete, and only a whole read gives the transcript.
    pub after_lost: bool,
    /// Who answered the page; none when no core was asked. An offset holds only for pages of the
    /// answerer that gave the pages before it.
    pub answered_by: Option<PageAnswerer>,
}

/// A run of the core, and what a page's request asked of it. Runs can count the items of one
/// transcript differently, and so can one run asked for more, such as the marks of held answers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PageAnswerer {
    pub run: u64,
    /// The optional fields the request set, in the order it sets them.
    pub asked: Vec<&'static str>,
}

impl TranscriptPage {
    /// The page of a transcript that holds nothing.
    pub fn empty() -> Self {
        Self {
            items: Vec::new(),
            complete: true,
            resume: None,
            after_lost: false,
            answered_by: None,
        }
    }
}

/// The core's mark of a point in a session's transcript (ADR-0824): opaque, it names the point
/// a later read starts right after.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TranscriptMark {
    /// The mark a later read sends as `after`.
    pub after: String,
    /// How many items of the read lie before the mark; a later read gives those after it again.
    pub settled: u64,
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

    /// The decoder that goes on where one of the program this one replaced stopped, or none when
    /// this core cannot carry decoders.
    fn carried_decoder(&self, _carried: CarriedDecoder) -> Option<Self::Decoder> {
        None
    }

    /// Prepares the agent session of an existing workspace (`session.open`), in `mode` when the
    /// interface asks for one and otherwise in the workspace's last mode. `claimed` names the
    /// sessions other session hosts claim (`CLAIMED_SESSIONS`).
    fn open(
        &self,
        workspace_id: &str,
        mode: Option<ConversationMode>,
        claimed: Vec<String>,
    ) -> impl Future<Output = Result<Launch, Failure>> + Send;

    /// Runs an application command such as `workspace.start` (`application.command`).
    fn command(
        &self,
        command: &str,
        arguments: Map<String, Value>,
    ) -> impl Future<Output = Result<CommandOutcome, Failure>> + Send;

    /// A page of the provider's own transcript of the workspace's session, for a launch the core
    /// marked `transcript`, or of `session_id`, the session a launch continues (ADR-0821). With
    /// `after`, a mark a read's last page gave, the read starts right after it and `offset` counts
    /// from there (ADR-0824). A core that reads no transcripts answers an empty, complete page.
    fn transcript(
        &self,
        _workspace_id: &str,
        _session_id: Option<&str>,
        _after: Option<&str>,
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

    /// Reports that the session host ended a command of a hosted session because of the memory it
    /// took (`session.command_outgrew`), so the core can tell its agent why. A core that does not
    /// take the report ignores it.
    fn command_outgrew(&self, _outgrew: &CommandOutgrew) -> impl Future<Output = ()> + Send {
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

    /// The core's own running processes. They end by themselves once this program is replaced in
    /// place, and the next one collects them.
    fn processes(&self) -> Vec<u32> {
        Vec::new()
    }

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

    /// The whole of a message of the owner's the core keeps, by its number. A core that keeps none
    /// fails with `ApplicationUnavailable` and the reason `command_unsupported`.
    fn read_message(
        &self,
        _message_id: &str,
    ) -> impl Future<Output = Result<String, Failure>> + Send {
        async {
            Err(Failure::new(FailureCode::ApplicationUnavailable).because("command_unsupported"))
        }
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
        _claimed: Vec<String>,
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
