//! Turns delivered to an agent's session: what another agent's turn, or the core itself, starts
//! (Lervo ADE rooms, "The core link and the session host").

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::ports::Decoded;
use crate::transcript::NoticeValue;

/// The core command that prepares an agent's session in a conversation (Lervo ADE rooms, "Joining").
pub const ROOM_JOIN: &str = "room.join";

/// `room.join`'s argument that names the sessions the session host runs. The core knows which
/// sessions an agent has in a conversation, and only the session host knows which of them run, so
/// with it the core continues the agent's running session instead of starting a second one
/// beside it (Lervo ADE rooms, "The core link and the session host").
pub const RUNNING_SESSIONS: &str = "runningSessionIds";

/// `room.join`'s and `core.open`'s argument that names the sessions other session hosts of the
/// user claim, each by the SHA-256 of its identifier in lowercase hex, as its claim file is named.
/// The core counts them as running, so it starts no session in place of one another host runs and
/// removes no record of it (Lervo ADE rooms, "The session to continue").
pub const CLAIMED_SESSIONS: &str = "claimedSessionDigests";

/// `room.join`'s argument that names, instead of a conversation and its agent, the session whose
/// provider the session host starts again from the launch this answers, though it still runs
/// (ADR-1065).
pub const RENEWS_SESSION: &str = "renewsSessionId";

/// A turn for another agent of the conversation (Lervo ADE rooms, "The core link and the session
/// host"). The session host gives it to the agent's session, joining the agent first through
/// `room.join` when it has none, and after the session's running turn.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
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

/// What a decoder answered for a delivered turn.
#[derive(Clone, Debug)]
pub enum DeliveredTurn {
    /// The bytes to write, with what to show once they are written.
    Encoded(Vec<u8>, Vec<Decoded>),
    /// The core could not be reached or did not answer in time, so the same turn may succeed
    /// later. What to show says why.
    Unanswered(Vec<Decoded>),
    /// The core answered and gave nothing to write; asking again would answer the same.
    Refused(Vec<Decoded>),
}

/// What a core says about delivered turns without being asked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CoreCall {
    /// A turn to start now (ADR-0700). It names no source session.
    Deliver(RoomDelivery),
    /// The core answers: a process started, so a turn it did not answer for may succeed now.
    Reached,
    /// The core sends turns from now on and takes reports.
    Watching,
    /// The core saved the owner's stop of this session.
    StopSaved(String),
    /// The core heard what became of the turn or message of this number.
    Reported(String),
    /// A line for a conversation.
    Notice(ConversationNotice),
    /// The core was tried and could not be reached, with the session host's code for why when
    /// it has one, such as `core_program_not_found` for a core that could not be started.
    Unreachable(Option<&'static str>),
    /// The process that sends turns ended, so nothing starts one until the core is reached.
    Lost,
}

/// What the core hears of a turn or of a message of the owner's, by its number.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnReport {
    /// The turn's `deliveryId`, or the message's `messageId`.
    pub id: String,
    /// Named with a turn that was written, and always with a message.
    pub session: Option<String>,
    pub outcome: TurnOutcome,
}

/// A line the core shows in a conversation without a session having written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConversationNotice {
    pub session: String,
    pub code: String,
    pub parameters: BTreeMap<String, NoticeValue>,
    pub created_at_ms: u64,
}

/// What became of a turn, as the core hears it (core link, "Turns the core starts").
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TurnOutcome {
    /// The provider of its session has it.
    Written,
    /// It reached no provider, and why.
    Returned(String),
    /// The session host was cut off while it wrote, so nobody can tell; why.
    Unknown(String),
}

/// What became of the owner's stop in the core.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StopHeard {
    /// It is saved, or the core keeps no stops.
    Saved,
    /// The core holds the agent but could not save it, and says so in the conversation itself.
    Held,
    /// The core gave no answer.
    Nothing,
}

/// What the core hears first of all from a session host: the sessions whose turn runs now, and
/// those of which nobody can tell.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Running {
    pub turns: Vec<String>,
    pub unknown: Vec<String>,
    /// The sessions the owner stopped without the core having saved it.
    pub unsaved_stops: Vec<String>,
    /// What became of the owner's messages, as far as the core may not have heard.
    pub messages: Vec<TurnReport>,
}

/// What tells which turns run, asked when the core starts sending turns.
pub type RunningTurns = Box<dyn Fn() -> Running + Send + Sync>;

/// Where a core sends its calls. It is called from the core's own task, so it must not block.
pub type CallSink = Box<dyn Fn(CoreCall) + Send + Sync>;
