//! Ending a native session's provider together with what it started (core link, "Turns the core
//! starts"): asked first with SIGTERM, and killed with SIGKILL once that takes too long. Every end
//! of a session takes this way, whatever ended it; the end of a turn ends nothing, since a provider
//! may keep work running in the background across turns. Stop's own ending of a turn that runs on
//! goes by the brake instead.

use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use lervo_session_stream::StreamProcess;
use lervo_session_stream::family::{Ended, Family};
use tokio::time::Sleep;

/// How long a provider asked to end with SIGTERM may take to run its own shutdown, such as its
/// session-end hook, before the session host kills it and what it started. It stays below the
/// lifecycle's 10-second stop deadline, so a mode switch never times out on a slow hook; a hook cut
/// short leaves the end to the exit report.
const STOP_GRACE: Duration = Duration::from_secs(8);
/// How long a provider that closed its output by itself, and what it started, may take to end.
pub(super) const EXIT_GRACE: Duration = Duration::from_secs(5);

/// What the provider started, as a look found it when its last turn finished. A process that leads
/// a group of its own loses every tie to a provider that ended by itself, and only this still
/// knows it then.
#[derive(Clone)]
pub(super) struct Known {
    provider: Option<u32>,
    family: Arc<Mutex<Option<Family>>>,
}

impl Known {
    pub(super) fn new(provider: Option<u32>) -> Self {
        Self {
            provider,
            family: Arc::default(),
        }
    }

    /// Looks at what the provider started now, off the async workers.
    pub(super) fn remember(&self) {
        let Some(provider) = self.provider else {
            return;
        };
        let family = Arc::clone(&self.family);
        tokio::task::spawn_blocking(move || {
            let found = Family::find(provider);
            *family.lock().unwrap_or_else(PoisonError::into_inner) = Some(found);
        });
    }

    fn take(&self) -> Option<Family> {
        self.family
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
    }
}

/// The end of a session's provider, from when it is asked until what became of it is known.
#[derive(Default)]
pub(super) struct Ending {
    /// The provider and what it started, from when they were asked to end.
    family: Option<Family>,
    /// When what was asked to end is killed.
    until: Option<Instant>,
    /// The kill waits for `until`.
    pub(super) armed: bool,
    /// What became of them, once known.
    ended: Option<Ended>,
}

impl Ending {
    /// Asks the provider and what it started to end, and arms the kill that follows `STOP_GRACE`
    /// later. A provider asked once is not asked again.
    pub(super) async fn ask(&mut self, process: &mut StreamProcess, kill: Pin<&mut Sleep>) {
        if self.until.is_some() || self.ended.is_some() {
            return;
        }
        let Some(pid) = process.id() else {
            return;
        };
        let asked = tokio::task::spawn_blocking(move || Family::ask(pid)).await;
        let Ok(family) = asked else {
            let _ = process.kill().await;
            return;
        };
        self.family = Some(family);
        self.until = Some(Instant::now() + STOP_GRACE);
        kill.reset(tokio::time::Instant::now() + STOP_GRACE);
        self.armed = true;
    }

    /// Kills what still runs of what was asked to end, once its time is up.
    pub(super) async fn kill(&mut self, process: &mut StreamProcess) {
        self.armed = false;
        self.ended = end(self.family.take(), process, Instant::now()).await;
    }

    /// Ends what is left once the provider's output closed, before the provider is waited for:
    /// what was asked has the rest of its time, and a provider that closed its output by itself
    /// is asked now, with what `known` found of it, and has `EXIT_GRACE`. One that ended by itself
    /// during a turn may have left what nothing ties to it, so something may be left. `None` when
    /// nothing could be looked at.
    pub(super) async fn finish(
        &mut self,
        process: &mut StreamProcess,
        known: &Known,
        mid_turn: bool,
    ) -> Option<Ended> {
        if self.ended.is_some() {
            return self.ended;
        }
        let (family, until) = match (self.family.take(), self.until) {
            (Some(family), Some(until)) => (Some(family), until),
            _ => {
                let pid = process.id()?;
                let earlier = known.take();
                let asked =
                    tokio::task::spawn_blocking(move || Family::ask_after(pid, earlier)).await;
                let ended = end(asked.ok(), process, Instant::now() + EXIT_GRACE).await;
                self.ended = ended.map(|ended| Ended {
                    left: ended.left || mid_turn,
                    ..ended
                });
                return self.ended;
            }
        };
        self.ended = end(family, process, until).await;
        self.ended
    }
}

/// Ends `family`, or the provider with what it started when it was not found before, off the async
/// workers.
async fn end(family: Option<Family>, process: &mut StreamProcess, until: Instant) -> Option<Ended> {
    let pid = process.id();
    let ended = tokio::task::spawn_blocking(move || {
        let family = family.or_else(|| pid.map(Family::find))?;
        Some(family.end(until))
    })
    .await;
    if ended.is_err() {
        let _ = process.kill().await;
    }
    ended.ok().flatten()
}
