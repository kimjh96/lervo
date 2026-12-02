//! The file of the turns the core may not have heard about, and of the sessions the owner stopped.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

use serde_json::{Value, json};

/// Turns and stopped sessions kept, the oldest forgotten first.
const KEPT: usize = 1024;

/// How far a turn came.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Phase {
    /// This session host writes it now.
    Writing,
    /// The provider has it.
    Written,
    /// An earlier session host ended while it wrote it.
    CutOff,
}

/// A turn by its `deliveryId`, and the session it is for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Entry {
    pub(crate) delivery: String,
    pub(crate) session: String,
    pub(super) phase: Phase,
}

#[derive(Default)]
pub(super) struct Ledger {
    turns: Vec<Entry>,
    stopped: Vec<String>,
}

impl Ledger {
    pub(super) fn begin(&mut self, delivery: &str, session: &str) {
        self.put(delivery, session, Phase::Writing);
    }

    pub(super) fn wrote(&mut self, delivery: &str, session: &str) {
        self.put(delivery, session, Phase::Written);
    }

    fn put(&mut self, delivery: &str, session: &str, phase: Phase) {
        self.settle(delivery);
        self.turns.push(Entry {
            delivery: delivery.to_owned(),
            session: session.to_owned(),
            phase,
        });
        let over = self.turns.len().saturating_sub(KEPT);
        self.turns.drain(..over);
    }

    /// True when the turn was kept.
    pub(super) fn settle(&mut self, delivery: &str) -> bool {
        let before = self.turns.len();
        self.turns.retain(|entry| entry.delivery != delivery);
        self.turns.len() < before
    }

    pub(super) fn unheard(&self) -> Vec<Entry> {
        let heard = |entry: &&Entry| entry.phase != Phase::Writing;
        self.turns.iter().filter(heard).cloned().collect()
    }

    /// True when it changed.
    pub(super) fn stop(&mut self, session: &str, stopped: bool) -> bool {
        if self.is_stopped(session) == stopped {
            return false;
        }
        self.stopped.retain(|known| known != session);
        if stopped {
            self.stopped.push(session.to_owned());
            let over = self.stopped.len().saturating_sub(KEPT);
            self.stopped.drain(..over);
        }
        true
    }

    pub(super) fn is_stopped(&self, session: &str) -> bool {
        self.stopped.iter().any(|known| known == session)
    }

    pub(super) fn text(&self) -> String {
        let turns: Vec<Value> = self
            .turns
            .iter()
            .map(|entry| {
                let written = entry.phase == Phase::Written;
                json!({"id": entry.delivery, "session": entry.session, "written": written})
            })
            .collect();
        json!({"turns": turns, "stopped": self.stopped}).to_string()
    }

    fn parse(text: &str) -> Option<Self> {
        let value: Value = serde_json::from_str(text).ok()?;
        let named = |value: &Value| value.as_str().map(str::to_owned);
        let turns = value.get("turns")?.as_array()?.iter().map(|turn| {
            Some(Entry {
                delivery: named(turn.get("id")?)?,
                session: named(turn.get("session")?)?,
                phase: if turn.get("written")?.as_bool()? {
                    Phase::Written
                } else {
                    Phase::CutOff
                },
            })
        });
        let stopped = value.get("stopped")?.as_array()?.iter().map(named);
        Some(Self {
            turns: turns.collect::<Option<_>>()?,
            stopped: stopped.collect::<Option<_>>()?,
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
