//! The commands a session accepts, and where each request's answer goes.

use std::collections::BTreeMap;

use lervo_session_core::paging::Direction;
use lervo_session_core::ports::SentImage;
use lervo_session_core::transcript::NoticeValue;
use lervo_session_protocol::{HostMessage, Identifier, RequestFailedMessageCode};

use super::Left;
use crate::messages;
use crate::rooms::{Room, RoomWork, SESSION_ENDED};
use crate::subscriber::{Output, Subscriber};
use crate::turns::Arrival;
use tokio::sync::oneshot;

/// Where a request's answer goes: the requesting connection, within its reply budget.
pub(crate) struct Reply {
    output: Output,
    /// The application command the request ran, when it was one.
    command: Option<String>,
    /// The numbered message of the owner's it answers, on its way until this is dropped.
    arrival: Option<Arrival>,
}

impl Reply {
    pub(crate) fn new(output: &Output) -> Self {
        Self {
            output: output.clone(),
            command: None,
            arrival: None,
        }
    }

    /// The same reply for the application command `command`, whose name a failure is recorded
    /// with: the diagnostics log then says which command failed.
    pub(crate) fn of_command(mut self, command: &str) -> Self {
        self.command = Some(command.to_owned());
        self
    }

    /// The same reply for a message of the owner's, which keeps what the answer says of it.
    pub(crate) fn of_message(mut self, arrival: Option<Arrival>) -> Self {
        self.arrival = arrival;
        self
    }

    /// Queues the answer. A connection that is gone or too far behind has closed, and its client
    /// fails the request when it reconnects.
    pub(crate) fn send(&self, message: HostMessage) {
        if let Some(arrival) = &self.arrival {
            arrival.answered(matches!(message, HostMessage::SessionSentMessage(_)));
        }
        let _ = self.output.send_for(self.command.as_deref(), &message);
    }
}

/// A request for a page of conversation items.
pub(crate) struct Range {
    pub request: Identifier,
    pub anchor: Option<String>,
    pub direction: Direction,
    pub limit: u64,
    /// Whether the client asked for the page's sequence, which an older client cannot read.
    pub with_sequence: bool,
    pub reply: Reply,
}

/// Commands a session accepts. Each actor answers the commands its conversation mode supports.
pub(crate) enum Command {
    Attach {
        after_sequence: u64,
        subscriber: Subscriber,
    },
    Detach {
        connection: u64,
    },
    Input(Vec<u8>),
    Resize {
        columns: u16,
        rows: u16,
    },
    Send {
        request: Identifier,
        text: String,
        /// The images the message carries, as the protocol checked them.
        images: Vec<SentImage>,
        /// The number the interface gave it, if it gave one.
        message_id: Option<String>,
        /// What it kept when it arrived, so a stop after it holds for it (`Turns::stopped_since`).
        arrived: u64,
        /// When the owner sent it, which it may wait long after.
        pressed_at_ms: u64,
        reply: Reply,
    },
    /// The owner pressed Stop: what waits goes back. The provider was asked to stop already,
    /// unless the core must be asked how (`ask`).
    OwnerStopped {
        ask: bool,
    },
    /// Stops the turn of a session whose provider no stop reaches, which fails.
    Interrupt {
        request: Identifier,
        reply: Reply,
    },
    /// Answers the agent's question with choices (Lervo ADE sessions, "Questions").
    Answer {
        request: Identifier,
        /// The question's `choices.requestId`.
        question: String,
        answers: BTreeMap<String, String>,
        reply: Reply,
    },
    Range(Range),
    Stop,
    /// Ends an ended session's retention early, so its actor exits and its memory returns.
    Release,
    /// Gives the session a turn another agent's mention delivered, after its running turn
    /// (Lervo ADE rooms).
    Deliver {
        delivery_id: String,
        text: String,
    },
    /// Asks a session that waits for it (`RoomWork::Renews`) to end its provider, so that it starts
    /// again on the settings of now. A session with work by then declines by dropping `agrees`; one
    /// that agrees answers where what it leaves will come once the provider ended.
    Renew {
        agrees: oneshot::Sender<oneshot::Receiver<Left>>,
    },
    /// The provider does not start again, so what waits for that goes to the one that runs.
    RunOn,
    /// The core answers, so the turns it did not answer for may be tried again.
    CoreReached,
    /// Shows a line of what the conversation's room did, such as a delivery that failed.
    Notice {
        code: String,
        parameters: BTreeMap<String, NoticeValue>,
        /// When the core said it; none for what this session host says now.
        created_at_ms: Option<u64>,
    },
}

impl Command {
    /// Answers a turn that reaches no provider, so that whoever gave it gives it again.
    pub(crate) fn give_back(self, room: &Room) {
        match self {
            Self::Send { request, reply, .. } => {
                let code = RequestFailedMessageCode::SessionEnded;
                reply.send(messages::failed(&request, code));
            }
            Self::Deliver { delivery_id, .. } => {
                let code = SESSION_ENDED.to_owned();
                // The worker outlives every session; a host shutting down drops the note.
                let _ = room.work.send(RoomWork::Unwritten { delivery_id, code });
            }
            _ => {}
        }
    }
}
