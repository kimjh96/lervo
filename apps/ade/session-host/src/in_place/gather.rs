//! Lets every session stand still at once and replaces the program. Until the new program runs,
//! this one owns everything it lends, so a takeover that is put off leaves each session going on
//! as if it had never been asked.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use lervo_session_core::ports::Core;
use lervo_session_protocol::Identifier;
use lervo_session_stream::LentFile;
use tokio::sync::{MutexGuard, oneshot, watch};
use tokio::time::{Instant, timeout};

use super::record::{Carried, CarriedSession, Record};
use crate::diagnostics::Field;
use crate::host::Host;
use crate::native::{Ask, CarriedNative, Stood};
use crate::rooms::{CarriedRoom, RoomWork};
use crate::session::SessionHandle;
use crate::successor::Replace;

/// How long the sessions have to stand still together. One that stands already shows nothing new
/// meanwhile, so this is also the longest pause a person can see.
const GATHERING: Duration = Duration::from_secs(30);
/// How long standing sessions have to hand over their providers.
const LEAVING: Duration = Duration::from_secs(2);
/// How long after a try that was put off the next one comes.
const NEXT_TRY: Duration = Duration::from_secs(120);

/// Why a takeover was put off, as `host.in_place_put_off` names it.
mod put_off {
    /// A session did not stand still in time, such as one in the middle of a long reply.
    pub(super) const SESSIONS_BUSY: &str = "sessions_busy";
    /// A terminal session runs, which no other program can take up.
    pub(super) const TERMINAL_OPEN: &str = "terminal_open";
    /// A session did something else after all stood still.
    pub(super) const SESSION_MOVED: &str = "session_moved";
    /// The sessions or the delivery worker did not answer in time.
    pub(super) const LEAVING_LATE: &str = "leaving_late";
    /// The turns could not be saved.
    pub(super) const TURNS_UNSAVED: &str = "turns_unsaved";
    /// The files or the record could not be handed over.
    pub(super) const RECORD_FAILED: &str = "record_failed";
    /// The system did not start the new program.
    pub(super) const REPLACE_FAILED: &str = "replace_failed";
}

/// Lets the sessions go on, however the try ended.
struct GoOn<'a>(&'a watch::Sender<Ask>);

impl Drop for GoOn<'_> {
    fn drop(&mut self) {
        self.0.send_replace(Ask::GoOn);
    }
}

/// Replaces this program with an installed one while sessions run.
pub(crate) struct InPlace {
    replace: Replace,
    record: PathBuf,
    /// The session host's lock, shared with the guard `serve` holds.
    lock: File,
    next_try: Option<Instant>,
}

impl InPlace {
    pub(crate) fn new(replace: Replace, record: PathBuf, lock: File) -> Self {
        Self {
            replace,
            record,
            lock,
            next_try: None,
        }
    }

    /// One try to go on as `executable`, unless the last one was a moment ago. Returns only when
    /// it was put off, which the diagnostics log names with the reason.
    pub(crate) async fn attempt<C: Core>(&mut self, host: &Arc<Host<C>>, executable: &Path) {
        if self.next_try.is_some_and(|at| Instant::now() < at) {
            return;
        }
        let reason = {
            let _go_on = GoOn(&host.ask);
            match self.hand_over(host, executable).await {
                Ok(never) => match never {},
                Err(reason) => reason,
            }
        };
        self.next_try = Some(Instant::now() + NEXT_TRY);
        host.diagnostics
            .record("host.in_place_put_off", &[("reason", Field::Code(reason))]);
    }

    async fn hand_over<C: Core>(
        &self,
        host: &Arc<Host<C>>,
        executable: &Path,
    ) -> Result<std::convert::Infallible, &'static str> {
        // Held until the new program runs, so no session starts or switches meanwhile.
        let Ok(gathered) = timeout(GATHERING, gather(host)).await else {
            name_waited_for(host);
            return Err(put_off::SESSIONS_BUSY);
        };
        let _serial = gathered?;
        let (left, room) = timeout(LEAVING, leave(host))
            .await
            .map_err(|_| put_off::LEAVING_LATE)??;
        if !host.room.turns.save().await {
            return Err(put_off::TURNS_UNSAVED);
        }
        // Nothing waits from here on, so nothing can move between the last look and the end.
        if !left.iter().all(|(handle, _)| handle.is_unasked()) {
            return Err(put_off::SESSION_MOVED);
        }
        Err(self.replace(host, executable, left, room))
    }

    /// Lends what the next program needs and starts it. Returns why it does not run, with
    /// everything taken back.
    fn replace<C: Core>(
        &self,
        host: &Host<C>,
        executable: &Path,
        left: Vec<(SessionHandle, CarriedNative)>,
        room: CarriedRoom,
    ) -> &'static str {
        let reason = match self.lend(host, left, room) {
            Ok(()) => {
                let error = (self.replace)(executable);
                let code = format!("{:?}", error.kind());
                host.diagnostics
                    .record("host.replace_failed", &[("code", Field::Code(&code))]);
                put_off::REPLACE_FAILED
            }
            Err(_) => put_off::RECORD_FAILED,
        };
        let lock_lent = usize::from(LentFile::take_back(&self.lock).is_err());
        let lent = host.claims.take_back() + lock_lent;
        if lent > 0 {
            // A provider started later would hold these locks for as long as it runs.
            host.diagnostics.record(
                "host.files_still_lent",
                &[("count", Field::Number(lent as u64))],
            );
        }
        Record::discard(&self.record);
        reason
    }

    fn lend<C: Core>(
        &self,
        host: &Host<C>,
        left: Vec<(SessionHandle, CarriedNative)>,
        room: CarriedRoom,
    ) -> std::io::Result<()> {
        let sessions = {
            let registry = host.registry();
            let workspace_of = |session: &str| {
                let mut own = registry.workspaces.iter();
                own.find(|(_, latest)| latest.as_str() == session)
                    .map(|(workspace, _): (&Identifier, _)| workspace.as_str().to_owned())
            };
            left.into_iter()
                .map(|(handle, native)| CarriedSession {
                    workspace: workspace_of(&native.session),
                    channel: handle.channel,
                    native,
                })
                .collect()
        };
        let carried = Carried {
            claims: host.claims.lend()?,
            next_channel: host.next_channel.load(Ordering::Relaxed),
            room,
            core: host.core.processes(),
            sessions,
        };
        Record::new(LentFile::lend(&self.lock)?, carried).write(&self.record)
    }
}

/// Waits until every running session stands still at one moment, and keeps others from starting.
async fn gather<C: Core>(host: &Host<C>) -> Result<MutexGuard<'_, ()>, &'static str> {
    host.ask.send_replace(Ask::Stand);
    loop {
        for handle in running(host) {
            if let Some(Stood::Blocked(reason)) =
                stands(&handle, |stood| !matches!(stood, Stood::Busy(_))).await?
            {
                return Err(reason);
            }
        }
        let serial = host.lifecycle.lock().await;
        // A session that started, or went on for a command, while the others were waited for.
        let still = |handle: &SessionHandle| {
            handle
                .standing()
                .is_some_and(|standing| *standing.borrow() == Stood::Still)
        };
        if running(host).iter().all(still) {
            return Ok(serial);
        }
    }
}

/// Names in the diagnostics log each session that did not stand still in time, and what of it is
/// half done.
fn name_waited_for<C: Core>(host: &Host<C>) {
    let registry = host.registry();
    for (session, handle) in &registry.sessions {
        let stood = handle.standing().filter(|_| handle.is_running());
        let Some(condition) = stood.and_then(|stood| stood.borrow().condition()) else {
            continue;
        };
        host.diagnostics.record(
            "host.in_place_waited_for",
            &[
                ("session", Field::Code(session.as_str())),
                ("condition", Field::Code(condition)),
            ],
        );
    }
}

/// Takes what every session, all standing still, and the delivery worker leave.
async fn leave<C: Core>(
    host: &Host<C>,
) -> Result<(Vec<(SessionHandle, CarriedNative)>, CarriedRoom), &'static str> {
    host.ask.send_replace(Ask::Leave);
    let mut left = Vec::new();
    for handle in running(host) {
        match stands(&handle, |stood| *stood != Stood::Still).await? {
            Some(Stood::Left(native)) => left.push((handle, CarriedNative::clone(&native))),
            Some(_) => return Err(put_off::SESSION_MOVED),
            // Its provider ended, so there is nothing to take up.
            None => {}
        }
    }
    let (answer, answered) = oneshot::channel();
    let _ = host.room.work.send(RoomWork::HandOver(answer));
    let room = answered.await.map_err(|_| put_off::LEAVING_LATE)?;
    Ok((left, room))
}

fn running<C: Core>(host: &Host<C>) -> Vec<SessionHandle> {
    let registry = host.registry();
    let sessions = registry.sessions.values();
    sessions
        .filter(|handle| handle.is_running())
        .cloned()
        .collect()
}

/// Where the session stands once `until` holds; none when it ended first.
async fn stands(
    handle: &SessionHandle,
    until: impl Fn(&Stood) -> bool,
) -> Result<Option<Stood>, &'static str> {
    let mut standing = handle.standing().ok_or(put_off::TERMINAL_OPEN)?;
    let stood = async {
        let stood = standing.wait_for(|stood| until(stood)).await;
        stood.ok().map(|stood| stood.clone())
    };
    tokio::select! {
        stood = stood => Ok(stood),
        () = handle.ended() => Ok(None),
    }
}
