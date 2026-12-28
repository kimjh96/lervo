//! The file of the turns the core may not have heard about, and of the sessions the owner stopped.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

use lervo_session_core::ports::ConversationNotice;
use serde_json::{Value, json};

use super::kept_notices;

/// How the number of a message of the owner's starts.
const MESSAGE: &str = "msg_";

/// Turns, stopped sessions, and lines kept, the oldest forgotten first.
const KEPT: usize = 1024;

/// How far a turn came, or a message of the owner's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Phase {
    /// This session host asks the core for it now. Cut off here it reached no provider, so it may
    /// start again and nothing is kept of it.
    Asking,
    /// This session host writes it now.
    Writing,
    /// The provider has it.
    Written,
    /// A message that reached no provider, and whose words the owner has back.
    Returned,
    /// An earlier session host ended while it wrote it.
    CutOff,
}

impl Phase {
    /// What the file calls it.
    fn name(self) -> &'static str {
        match self {
            Self::Asking => "asking",
            Self::Writing | Self::CutOff => "writing",
            Self::Written => "written",
            Self::Returned => "returned",
        }
    }
}

/// A turn by its `deliveryId` or a message by its `messageId`, and the session it is for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Entry {
    pub(crate) id: String,
    pub(crate) session: String,
    pub(crate) phase: Phase,
}

#[derive(Default)]
pub(super) struct Ledger {
    turns: Vec<Entry>,
    stopped: Vec<Stop>,
    notices: Vec<ConversationNotice>,
    /// What became of each message of the owner's, kept after the core heard of it, so the
    /// interface can ask after a restart.
    ended: Vec<(String, Phase)>,
}

/// What became of a message of the owner's, as `message.check` answers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MessageOutcome {
    /// This session host has it and did not answer it yet.
    Pending,
    Written,
    Returned,
    /// An earlier session host was cut off while it gave it.
    Unknown,
    /// Never had, or forgotten long ago.
    Absent,
}

/// A session the owner stopped, until the owner writes there.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Stop {
    session: String,
    /// Whether the core saved it.
    saved: bool,
}

impl Ledger {
    pub(super) fn put(&mut self, id: &str, session: &str, phase: Phase) {
        self.settle(id);
        if id.starts_with(MESSAGE) && matches!(phase, Phase::Written | Phase::Returned) {
            self.end(id, phase);
        }
        self.turns.push(Entry {
            id: id.to_owned(),
            session: session.to_owned(),
            phase,
        });
        let over = self.turns.len().saturating_sub(KEPT);
        self.turns.drain(..over);
    }

    /// Keeps what became of a message, which the core need not hear.
    pub(super) fn end(&mut self, id: &str, phase: Phase) {
        self.ended.retain(|(ended, _)| ended != id);
        self.ended.push((id.to_owned(), phase));
        let over = self.ended.len().saturating_sub(KEPT);
        self.ended.drain(..over);
    }

    /// True when the turn was kept.
    pub(super) fn settle(&mut self, id: &str) -> bool {
        let before = self.turns.len();
        self.turns.retain(|entry| entry.id != id);
        self.turns.len() < before
    }

    pub(super) fn message_outcome(&self, id: &str) -> MessageOutcome {
        let phase = self
            .turns
            .iter()
            .find(|entry| entry.id == id)
            .map(|entry| entry.phase);
        let ended = || {
            self.ended
                .iter()
                .find(|(ended, _)| ended == id)
                .map(|(_, phase)| *phase)
        };
        match phase.or_else(ended) {
            Some(Phase::Asking | Phase::Writing) => MessageOutcome::Pending,
            Some(Phase::Written) => MessageOutcome::Written,
            Some(Phase::Returned) => MessageOutcome::Returned,
            Some(Phase::CutOff) => MessageOutcome::Unknown,
            None => MessageOutcome::Absent,
        }
    }

    pub(super) fn unheard(&self) -> Vec<Entry> {
        let over = |entry: &&Entry| !matches!(entry.phase, Phase::Asking | Phase::Writing);
        self.turns.iter().filter(over).cloned().collect()
    }

    /// True when it changed.
    pub(super) fn stop(&mut self, session: &str, stopped: bool) -> bool {
        if self.is_stopped(session) == stopped {
            return false;
        }
        self.stopped.retain(|stop| stop.session != session);
        if stopped {
            self.stopped.push(Stop {
                session: session.to_owned(),
                saved: false,
            });
            let over = self.stopped.len().saturating_sub(KEPT);
            self.stopped.drain(..over);
        }
        true
    }

    pub(super) fn is_stopped(&self, session: &str) -> bool {
        self.stopped.iter().any(|stop| stop.session == session)
    }

    /// True when the core had not saved the stop before.
    pub(super) fn stop_saved(&mut self, session: &str) -> bool {
        let unsaved = |stop: &&mut Stop| stop.session == session && !stop.saved;
        let found = self.stopped.iter_mut().find(unsaved);
        found.map(|stop| stop.saved = true).is_some()
    }

    pub(super) fn unsaved_stops(&self) -> Vec<String> {
        let unsaved = self.stopped.iter().filter(|stop| !stop.saved);
        unsaved.map(|stop| stop.session.clone()).collect()
    }

    pub(super) fn keep_notice(&mut self, notice: ConversationNotice) {
        self.notices.push(notice);
        let over = self.notices.len().saturating_sub(KEPT);
        self.notices.drain(..over);
    }

    pub(super) fn kept_notices(&self, session: &str) -> Vec<ConversationNotice> {
        let kept = self.notices.iter();
        let kept = kept.filter(|notice| notice.session == session);
        kept.cloned().collect()
    }

    /// True when some were kept.
    pub(super) fn notices_shown(&mut self, session: &str) -> bool {
        let before = self.notices.len();
        self.notices.retain(|notice| notice.session != session);
        self.notices.len() < before
    }

    pub(super) fn text(&self) -> String {
        let turns: Vec<Value> = self
            .turns
            .iter()
            .map(|entry| {
                json!({"id": entry.id, "session": entry.session, "phase": entry.phase.name()})
            })
            .collect();
        let stopped: Vec<Value> = self
            .stopped
            .iter()
            .map(|stop| json!({"session": stop.session, "saved": stop.saved}))
            .collect();
        let notices: Vec<Value> = self.notices.iter().map(kept_notices::written).collect();
        let ended: Vec<Value> = self
            .ended
            .iter()
            .map(|(id, phase)| json!({"id": id, "phase": phase.name()}))
            .collect();
        json!({"turns": turns, "stopped": stopped, "notices": notices, "ended": ended}).to_string()
    }

    fn parse(text: &str) -> Option<Self> {
        let value: Value = serde_json::from_str(text).ok()?;
        let named = |value: &Value| value.as_str().map(str::to_owned);
        let turns = value.get("turns")?.as_array()?.iter().map(|turn| {
            Some(Entry {
                id: named(turn.get("id")?)?,
                session: named(turn.get("session")?)?,
                phase: match turn.get("phase")?.as_str()? {
                    "asking" => Phase::Asking,
                    "writing" => Phase::CutOff,
                    "written" => Phase::Written,
                    "returned" => Phase::Returned,
                    _ => return None,
                },
            })
        });
        let stopped = value.get("stopped")?.as_array()?.iter().map(|stop| {
            Some(Stop {
                session: named(stop.get("session")?)?,
                saved: stop.get("saved")?.as_bool()?,
            })
        });
        let notices = value.get("notices")?.as_array()?;
        let notices = notices.iter().map(kept_notices::read);
        // A file from before it keeps none.
        let ended = value
            .get("ended")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice);
        let ended = ended.iter().map(|ended| {
            let phase = match ended.get("phase")?.as_str()? {
                "written" => Phase::Written,
                "returned" => Phase::Returned,
                _ => return None,
            };
            Some((named(ended.get("id")?)?, phase))
        });
        let mut turns = turns.collect::<Option<Vec<_>>>()?;
        turns.retain(|entry| entry.phase != Phase::Asking);
        Some(Self {
            turns,
            stopped: stopped.collect::<Option<_>>()?,
            notices: notices.collect::<Option<_>>()?,
            ended: ended.collect::<Option<_>>()?,
        })
    }
}

/// What the file at `path` holds, and whether it was unreadable and moved aside.
pub(super) fn read(path: &Path) -> (Ledger, bool) {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return (Ledger::default(), false),
        Err(_) => String::new(),
    };
    match Ledger::parse(&text) {
        Some(ledger) => (ledger, false),
        None => {
            let _ = fs::rename(path, path.with_extension("unreadable"));
            (Ledger::default(), true)
        }
    }
}

/// Replaces the file at once, so a cut leaves the old one or the new one.
pub(super) fn write(path: &Path, text: &str) -> io::Result<()> {
    let temporary = path.with_extension("tmp");
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temporary)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    fs::rename(&temporary, path)
}
