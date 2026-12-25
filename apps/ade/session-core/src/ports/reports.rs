//! What a core adapter tells the session host about itself, for its diagnostics log, rather than
//! for an interface: reports of identifiers, counts, and codes, and its process's standard error.

use std::sync::Arc;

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
    /// A stream decoder opened again on another process inside a turn: it left a replaced
    /// process at a line boundary, or its process ended. What only the last process knew of the
    /// turn is lost, such as tool calls waiting for their results.
    DecoderMoved {
        session_id: String,
        /// The process the decoder left.
        from: u64,
        /// The process it opened on.
        to: u64,
        /// Whether that process heard that the turn runs, so it stops the turn and judges its end.
        carried: bool,
    },
    /// A process from a newly installed `lervo` answered and became current, and the one it
    /// replaced drains: it ends once no decoder holds it inside a line, a streaming message, or a
    /// waiting question, and the requests that pin it or wait on it end.
    CoreSwapped {
        /// The process that became current.
        generation: u64,
        /// The process it replaced.
        replaced: u64,
        /// Stream decoders that hold the replaced process inside a turn, each keeping it until
        /// it reaches a line boundary outside a streaming message and a waiting question.
        held: u64,
        /// Stream decoder requests that keep the replaced process, from before each is sent
        /// until its answer is read. One already sent also counts in `waiting`.
        pinned: u64,
        /// Requests that waited for the replaced process's answer.
        waiting: u64,
    },
    /// The core's own process could not be started, so no request reaches it until a start
    /// succeeds.
    CoreNotStarted {
        /// Which start of the core's process it was, counting from 1.
        generation: u64,
        /// The program the session host ran, as it named it, such as `lervo` looked up on its
        /// `PATH`. It may be a path, so the diagnostics log keeps only its name and whether it
        /// was looked up on the `PATH`.
        program: String,
        /// Why, as a code: the program was not found, may not be run, or did not start.
        cause: &'static str,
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
    /// No process of the core took the report that a session's provider ended, so the core may
    /// hold the session as running.
    SessionExitUnreported {
        session_id: String,
        /// Why, as a code: the process could not be asked what it takes, or did not take it.
        cause: &'static str,
    },
    /// No process of the core took the report that a command was ended because of its memory, so
    /// its agent may not hear why it ended.
    CommandOutgrewUnreported {
        session_id: String,
        /// Why, as `SessionExitUnreported` says it, or that the process does not take the report.
        cause: &'static str,
    },
}

/// A command of a hosted session that the session host ended because of the memory it took.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommandOutgrew {
    pub session_id: String,
    /// The program of the command that held the most, by its file name.
    pub program: String,
    /// What the command took when it was looked at, and what one command may take.
    pub bytes: u64,
    pub limit_bytes: u64,
    /// Whether everything the command ran ended.
    pub ended: bool,
}

/// Where a core adapter sends its reports. It must not block: the adapter calls it while it
/// serves a session.
pub type CoreReports = Arc<dyn Fn(CoreReport) + Send + Sync>;

/// Where a core adapter sends what its own process writes to standard error: the generation of
/// the process and a chunk of bytes, in order for one process. The bytes may hold file paths and
/// whatever else the process chose to say, so they are kept for diagnosis and never shown in an
/// interface. It must not block.
pub type CoreErrors = Arc<dyn Fn(u64, &[u8]) + Send + Sync>;
