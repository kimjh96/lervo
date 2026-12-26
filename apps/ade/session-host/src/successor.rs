//! The session host follows its own installed executable (session-host protocol, "Following an
//! installed session host"). An install replaces the file beneath a running session host, which
//! keeps running what it started from. Once the file at its path has stood unchanged for `SETTLED`
//! and names another version, the session host hands over. At a check at which nothing it runs has
//! work that ending it would cut, it ends as on SIGTERM, and `main` starts the installed file in its
//! place. While something runs, a file that can takes over inside this process (`in_place`).

mod version;

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use lervo_session_core::ports::Core;
use tokio::sync::oneshot;
use tokio::time::Instant;

use crate::diagnostics::{Diagnostics, Field};
use crate::host::Host;

use version::{ASK_DEADLINE, HandOver, NoAnswer, NoVersion, ask_hand_over, ask_version};
pub use version::{hand_over_format_line, version_line};

/// How long the installed file stands unchanged before it counts, as long as the shell waits for an
/// install's files (`app_versions`), so a file still being copied never starts.
const SETTLED: Duration = Duration::from_secs(60);
/// How often one installed file is asked while it gives no answer in time, `SETTLED` apart. macOS
/// checks a new file for malware at its first start, one file after the other for the whole
/// computer, so a good file is silent for as long as others are ahead of it. A file that never
/// answers is given up after the last ask.
const MOST_ASKS: u32 = 10;

/// Records that an installed file named no version, and why.
fn record_unknown(diagnostics: &Diagnostics, reason: NoVersion) {
    let reason = Field::Code(reason.code());
    diagnostics.record("host.successor_unknown", &[("reason", reason)]);
}

/// Replaces this program with the one at the path inside this process. Returns only when the
/// system refused.
pub type Replace = Box<dyn Fn(&Path) -> std::io::Error + Send + Sync>;

/// The executable a session host follows: the file at the path it started from.
pub struct Following {
    executable: PathBuf,
    replace: Option<Replace>,
}

impl Following {
    /// Hands over only when nothing runs.
    #[must_use]
    pub fn at(executable: PathBuf) -> Self {
        Self {
            executable,
            replace: None,
        }
    }

    /// Also hands over while sessions run, through `replace`.
    #[must_use]
    pub fn replaced_by(self, replace: Replace) -> Self {
        Self {
            replace: Some(replace),
            ..self
        }
    }

    pub(crate) fn take_replace(&mut self) -> Option<Replace> {
        self.replace.take()
    }
}

/// One file as the file system tells it apart: an install that copies or renames in another file
/// gives another stamp, also when it keeps the modification time.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Stamp {
    identity: (u64, u64),
    changed: (i64, i64),
    modified: Option<SystemTime>,
    len: u64,
}

fn stamp(path: &Path) -> Option<Stamp> {
    let metadata = std::fs::metadata(path).ok()?;
    #[cfg(unix)]
    let (identity, changed) = {
        use std::os::unix::fs::MetadataExt;
        (
            (metadata.dev(), metadata.ino()),
            (metadata.ctime(), metadata.ctime_nsec()),
        )
    };
    #[cfg(not(unix))]
    let (identity, changed) = ((0, 0), (0, 0));
    Some(Stamp {
        identity,
        changed,
        modified: metadata.modified().ok(),
        len: metadata.len(),
    })
}

/// The installed file's stamps, check by check: the one already known, which this session host
/// started from or which named no other version, and another one with when it was first seen.
#[derive(Debug)]
struct Watching {
    known: Option<Stamp>,
    other: Option<(Stamp, Instant)>,
    /// How often the other one gave no answer in time.
    silent: u32,
}

impl Watching {
    /// The installed file once it has stood unchanged for `settled` as another file than the
    /// known one. A file that cannot be read, or a start that could not be stamped, finds nothing.
    fn observe(
        &mut self,
        installed: Option<Stamp>,
        now: Instant,
        settled: Duration,
    ) -> Option<Stamp> {
        let installed = installed
            .filter(|installed| self.known.as_ref().is_some_and(|known| known != installed));
        let Some(installed) = installed else {
            self.other = None;
            return None;
        };
        match &self.other {
            Some((other, since)) if *other == installed => {
                (now.duration_since(*since) >= settled).then_some(installed)
            }
            _ => {
                self.other = Some((installed, now));
                self.silent = 0;
                None
            }
        }
    }

    /// Lets the other file, which gave no answer in time, settle again from `now`, so it is asked
    /// once more. Answers false once it was asked `MOST_ASKS` times.
    fn ask_again(&mut self, now: Instant) -> bool {
        self.silent += 1;
        if let Some((_, since)) = &mut self.other {
            *since = now;
        }
        self.silent < MOST_ASKS
    }

    /// Knows `stamp` from now on, so it is not asked again until another install.
    fn know(&mut self, stamp: Stamp) {
        self.known = Some(stamp);
        self.other = None;
    }
}

/// An installed file that names another version.
struct Found {
    stamp: Stamp,
    /// Whether it can take over inside this process.
    in_place: bool,
}

/// Follows the installed file and hands over once, through the channel `serve` waits on.
pub(crate) struct Successor {
    executable: PathBuf,
    settled: Duration,
    /// The version this session host names in its `welcome`.
    own: String,
    watching: Watching,
    /// How long an installed file has for one answer.
    answers_within: Duration,
    /// The installed file that names another version, while it stays in place.
    found: Option<Found>,
    handover: Option<oneshot::Sender<PathBuf>>,
}

impl Successor {
    /// A successor of the session host that names `own`, and what `serve` waits on: the file to
    /// start in its place.
    pub(crate) fn new(following: Following, own: String) -> (Self, oneshot::Receiver<PathBuf>) {
        Self::settling(following, own, SETTLED)
    }

    fn settling(
        following: Following,
        own: String,
        settled: Duration,
    ) -> (Self, oneshot::Receiver<PathBuf>) {
        let (handover, handed) = oneshot::channel();
        let known = stamp(&following.executable);
        let successor = Self {
            executable: following.executable,
            settled,
            own,
            watching: Watching {
                known,
                other: None,
                silent: 0,
            },
            answers_within: ASK_DEADLINE,
            found: None,
            handover: Some(handover),
        };
        (successor, handed)
    }

    /// When the file first seen at a check will have stood unchanged for `settled`, while one is
    /// settling: a check then finds it settled, and finding it, or another file, ends the wait.
    pub(crate) fn settles_at(&self) -> Option<Instant> {
        if self.handover.is_none() || self.found.is_some() {
            return None;
        }
        let (_, since) = self.watching.other.as_ref()?;
        Some(*since + self.settled)
    }

    /// One check at `now`: looks at the installed file, asks a settled new one its version, and
    /// hands over when one names another version and nothing is `occupied`. Returns the file when
    /// something is and the file can take over inside this process.
    pub(crate) async fn check(
        &mut self,
        now: Instant,
        occupied: impl FnOnce() -> bool,
        diagnostics: &Diagnostics,
    ) -> Option<PathBuf> {
        self.handover.as_ref()?;
        let installed = stamp(&self.executable);
        let replaced = |found: &Found| Some(&found.stamp) != installed.as_ref();
        if self.found.as_ref().is_some_and(replaced) {
            // Another install replaced the file meanwhile; it settles on its own.
            self.found = None;
        }
        if self.found.is_none() {
            let settled = self.watching.observe(installed, now, self.settled)?;
            let executable = self.executable.clone();
            let within = self.answers_within;
            let asked = tokio::task::spawn_blocking(move || {
                let version = ask_version(&executable, within)?;
                Ok((version, ask_hand_over(&executable, within)))
            })
            .await
            .unwrap_or(Err(NoVersion::NoAnswer(NoAnswer::Silent)));
            match asked {
                Ok((version, _)) if version == self.own => self.watching.know(settled),
                Ok((_, HandOver::Unanswered)) | Err(NoVersion::NoAnswer(NoAnswer::Silent))
                    if self.watching.ask_again(now) =>
                {
                    record_unknown(diagnostics, NoVersion::NoAnswer(NoAnswer::Silent));
                }
                Ok((_, hand_over)) => {
                    let field = ("handOver", Field::Code(hand_over.code()));
                    diagnostics.record("host.successor_found", &[field]);
                    self.found = Some(Found {
                        stamp: settled,
                        in_place: hand_over == HandOver::Same,
                    });
                }
                Err(reason) => {
                    // The shell still offers its restart; another install is asked again.
                    record_unknown(diagnostics, reason);
                    self.watching.know(settled);
                }
            }
        }
        let found = self.found.as_ref()?;
        if occupied() {
            return found.in_place.then(|| self.executable.clone());
        }
        if let Some(handover) = self.handover.take() {
            diagnostics.record(
                "host.handed_over",
                &[("pid", Field::Number(u64::from(std::process::id())))],
            );
            let _ = handover.send(self.executable.clone());
        }
        None
    }
}

impl<C: Core> Host<C> {
    /// Whether anything this session host runs has work that ending it would cut: a turn the core
    /// started that has not ended, or a session that is occupied (`Run::Occupied`).
    pub(crate) fn occupied(&self) -> bool {
        !self.room.turns.running().is_empty()
            || self
                .registry()
                .sessions
                .values()
                .any(crate::session::SessionHandle::is_occupied)
    }
}

#[cfg(test)]
mod tests;
