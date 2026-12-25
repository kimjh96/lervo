//! Starting sessions and switching their conversation mode. One provider process serves each
//! workspace: a switch stops the running process and waits for its end before the core prepares
//! the next one. Blocking work, such as opening an index or spawning a process, runs off the async
//! workers and outside the registry's lock.

use crate::diagnostics::Field;
use std::num::NonZeroU64;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use lervo_session_protocol::{HostMessage, Identifier, RequestFailedMessageCode};

use crate::claims::ClaimError;
use crate::holders::{TableUnread, lasting_holder};
use crate::host::Host;
use crate::messages;
use crate::native::{self, ExitReport, FirstInput, IndexPlace};
use crate::session::{Command, SessionHandle};
use crate::start_failures::{native_failed, pty_failed, start_failed};
use crate::terminal;
use lervo_session_core::ports::{ConversationMode, Core, Launch};

/// How long a mode switch waits for the running provider process to end. A native session kills
/// its provider 8 seconds after asking it to end, so this leaves room for that.
const STOP_DEADLINE: Duration = Duration::from_secs(10);

/// The `reason` of a `session_start_failed` for a session another session host runs.
const HELD_ELSEWHERE: &str = "session_held_elsewhere";

/// The `reason` of a `session_start_failed` for a new session whose earlier one may still run,
/// because the process table could not be read.
const PROCESSES_UNREAD: &str = "session_processes_unread";

/// The most sessions other hosts claim that a request names; the core ignores a longer list.
const NAMED_CLAIMED_SESSIONS: usize = 256;

/// Whose session a launch starts: the workspace's own, or an agent's that joined its conversation
/// (Lervo ADE rooms).
pub(crate) enum Role {
    Lead,
    Member,
}

impl<C: Core> Host<C> {
    /// The workspace's running session in `mode`, or a session the core prepares. A session that
    /// runs in another mode stops first; if it does not end in time, the switch fails with
    /// `session_stop_timeout` and the session keeps running.
    pub(crate) async fn open_workspace(
        &self,
        request: &Identifier,
        workspace: &Identifier,
        mode: Option<ConversationMode>,
    ) -> HostMessage {
        let _serial = self.lifecycle.lock().await;
        let running = self.registry().running(workspace);
        if let Some((session, handle)) = running {
            if mode.is_none_or(|mode| mode == handle.mode) {
                return opened(request, &session, workspace, &handle);
            }
            handle.send(Command::Stop).await;
            if !handle.ended_within(STOP_DEADLINE).await {
                return messages::failed(request, RequestFailedMessageCode::SessionStopTimeout);
            }
        }
        let claimed = self.claimed_elsewhere().await;
        match self.core.open(workspace.as_str(), mode, claimed).await {
            // Opening a conversation writes nothing; what it still has to send nobody wrote here.
            Ok(launch) => {
                self.start_as(request, &launch, Role::Lead, FirstInput::Other)
                    .await
            }
            Err(failure) => messages::core_failed(request, &failure),
        }
    }

    /// Ends every running session as the session host exits, as a stop ends one, so each provider
    /// and what it started are asked to end and are killed once that takes too long. A session
    /// whose actor does not get to the stop in time, such as one that waits for a slow core, has
    /// its provider ended with what it started through its brake. No session starts meanwhile.
    pub(crate) async fn end_sessions(&self) {
        let deadline = tokio::time::Instant::now() + STOP_DEADLINE;
        let _serial = tokio::time::timeout_at(deadline, self.lifecycle.lock())
            .await
            .ok();
        let running: Vec<SessionHandle> = self
            .registry()
            .sessions
            .values()
            .filter(|handle| handle.is_running())
            .cloned()
            .collect();
        // Each on its own, so one whose queue is full holds up no other session's stop.
        let stopping: Vec<_> = running
            .iter()
            .cloned()
            .map(|handle| {
                tokio::spawn(async move {
                    handle.send(Command::Stop).await;
                    handle.ended().await;
                })
            })
            .collect();
        for stop in stopping {
            let _ = tokio::time::timeout_at(deadline, stop).await;
        }
        for handle in running.iter().filter(|handle| handle.is_running()) {
            if let Some(brake) = handle.brake() {
                brake.force().await;
            }
        }
    }

    /// Reports the session's exit to the core once its process ends, after the request that
    /// started it has long been answered.
    pub(crate) fn exit_report(&self, session: &Identifier) -> ExitReport {
        let core = Arc::clone(&self.core);
        let session = session.as_str().to_owned();
        Box::new(move |exit_code, decoder, background| {
            tokio::spawn(async move {
                core.session_exited(&session, exit_code, decoder.as_deref(), background)
                    .await;
            });
        })
    }

    /// Starts the session of a launch the core returned with an application command, or confirms
    /// it when it already runs. `first_input` says who its first instruction is from.
    pub(crate) async fn start(
        &self,
        request: &Identifier,
        launch: &Launch,
        first_input: FirstInput,
    ) -> HostMessage {
        let _serial = self.lifecycle.lock().await;
        self.start_as(request, launch, Role::Lead, first_input)
            .await
    }

    /// Starts `launch` in its role while the caller holds the lifecycle lock.
    pub(crate) async fn start_as(
        &self,
        request: &Identifier,
        launch: &Launch,
        role: Role,
        first_input: FirstInput,
    ) -> HostMessage {
        let (Some(session), Some(workspace)) = (
            messages::identifier(&launch.session_id),
            messages::identifier(&launch.workspace_id),
        ) else {
            return messages::failed(request, RequestFailedMessageCode::WorkspaceStartFailed);
        };
        let in_use = {
            let mut registry = self.registry();
            registry.prune();
            registry.release_oldest_ended();
            self.watch.retain(registry.live());
            if let Some(running) = registry
                .sessions
                .get(&session)
                .filter(|handle| handle.is_running())
            {
                return opened(request, &session, &workspace, running);
            }
            registry
                .sessions
                .keys()
                .map(|session| session.as_str().to_owned())
                .collect::<Vec<_>>()
        };
        let channel = self.next_channel.fetch_add(1, Ordering::Relaxed);
        if let Err(refused) = self
            .claim(request, session.as_str(), channel, &launch.program)
            .await
        {
            return refused;
        }
        // Kept before anything can refuse the start, so a later one still knows it.
        let continues = self.continues(&session, launch.continues.clone()).await;
        let named = continues.as_deref().or(launch.continues.as_deref());
        let continued = match self
            .claim_continued(request, session.as_str(), channel, &launch.program, named)
            .await
        {
            Ok(continued) => continued,
            Err(refused) => {
                self.claims.release(session.as_str(), u64::from(channel));
                return refused;
            }
        };
        if let Some(continues) = continues.clone() {
            self.carry(&session, &launch.workspace_id, continues).await;
        }
        let started = match launch.mode {
            ConversationMode::Cli => {
                let (launch, session) = (launch.clone(), session.clone());
                tokio::task::spawn_blocking(move || terminal::prepare(&launch, session, channel))
                    .await
                    .map_err(|_| start_failed(request, "task_failed"))
                    .and_then(|prepared| prepared.map_err(|error| pty_failed(request, &error)))
                    .map(|prepared| prepared.start(self.watch.clone()))
            }
            ConversationMode::Native => {
                let transcript = if launch.transcript {
                    self.read_transcript(&launch.workspace_id, session.as_str())
                        .await
                        .ok()
                } else {
                    None
                };
                let on_exit = self.exit_report(&session);
                let (launch, session) = (launch.clone(), session.clone());
                let decoder = self.core.decoder(&launch);
                let place = IndexPlace {
                    root: self.indexes.clone(),
                    in_use,
                    diagnostics: self.diagnostics.clone(),
                };
                tokio::task::spawn_blocking(move || {
                    native::prepare(&launch, session, channel, decoder, &place, transcript)
                })
                .await
                .map_err(|_| start_failed(request, "task_failed"))
                .and_then(|prepared| prepared.map_err(|error| native_failed(request, &error)))
                .map(|prepared| prepared.start(self.surroundings(), on_exit, first_input))
            }
        };
        if let Some(continued) = continued {
            self.claims.release(continued, u64::from(channel));
        }
        match started {
            Ok(handle) => {
                self.release_at_end(&session, channel, &handle);
                self.diagnostics.record(
                    "session.started",
                    &[
                        ("session", Field::Code(session.as_str())),
                        ("mode", Field::Code(launch.mode.code())),
                        ("channel", Field::Number(u64::from(channel))),
                    ],
                );
                let message = opened(request, &session, &workspace, &handle);
                self.show_kept(session.as_str(), &handle).await;
                match role {
                    Role::Lead => self.registry().insert(workspace, session, handle),
                    Role::Member => self.registry().insert_member(session, handle),
                }
                message
            }
            Err(failure) => {
                self.claims.release(session.as_str(), u64::from(channel));
                failure
            }
        }
    }

    /// Claims the provider session for the process `channel` starts. A session another session
    /// host runs refuses with `session_start_failed` and the reason `session_held_elsewhere`, and
    /// nothing starts. So does one a process holds without a claim, such as a terminal's
    /// `claude --resume` (ADE sessions, "One process per session"). A process table that cannot
    /// be read refuses nothing.
    async fn claim(
        &self,
        request: &Identifier,
        session: &str,
        channel: u32,
        program: &str,
    ) -> Result<(), HostMessage> {
        self.take_claim(request, session, channel).await?;
        match lasting_holder(program, session).await {
            Ok(Some(process)) => {
                Err(self.refuse_claimed(request, session, channel, HELD_ELSEWHERE, Some(process)))
            }
            Ok(None) | Err(TableUnread) => Ok(()),
        }
    }

    /// Claims `continued`, the session its successor `session` has yet to carry, while that starts,
    /// and names it for the release after. The core takes that session for one at rest from what it was told, which
    /// misses a provider that outlived a killed session host, a terminal's `claude --resume`, and a
    /// claim past `NAMED_CLAIMED_SESSIONS`. One that still runs refuses the start as `claim` does,
    /// and so does a process table that cannot be read: the successor would run beside it. This
    /// host's own claim stays as it is: the core knows which sessions run here.
    async fn claim_continued<'launch>(
        &self,
        request: &Identifier,
        session: &str,
        channel: u32,
        program: &str,
        continued: Option<&'launch str>,
    ) -> Result<Option<&'launch str>, HostMessage> {
        let Some(continued) =
            continued.filter(|continued| *continued != session && !self.claims.holds(continued))
        else {
            return Ok(None);
        };
        self.take_claim(request, continued, channel).await?;
        let (reason, process) = match lasting_holder(program, continued).await {
            Ok(None) => return Ok(Some(continued)),
            Ok(Some(process)) => (HELD_ELSEWHERE, Some(process)),
            Err(TableUnread) => (PROCESSES_UNREAD, None),
        };
        Err(self.refuse_claimed(request, continued, channel, reason, process))
    }

    /// Takes the session's claim for `channel`, unless another session host has it. A claim the
    /// system cannot record is noted and stops nothing, as before claims.
    async fn take_claim(
        &self,
        request: &Identifier,
        session: &str,
        channel: u32,
    ) -> Result<(), HostMessage> {
        let claims = Arc::clone(&self.claims);
        let claimed = session.to_owned();
        let outcome =
            tokio::task::spawn_blocking(move || claims.claim(&claimed, u64::from(channel))).await;
        match outcome {
            Ok(Ok(())) => Ok(()),
            Ok(Err(ClaimError::Held)) => Err(self.refuse(request, session, HELD_ELSEWHERE, None)),
            Ok(Err(ClaimError::Io(_))) | Err(_) => {
                self.diagnostics
                    .record("claim.unavailable", &[("session", Field::Code(session))]);
                Ok(())
            }
        }
    }

    /// Refuses a start as `refuse` does, after releasing the claim it took on `session`.
    fn refuse_claimed(
        &self,
        request: &Identifier,
        session: &str,
        channel: u32,
        reason: &str,
        process: Option<u32>,
    ) -> HostMessage {
        self.claims.release(session, u64::from(channel));
        self.refuse(request, session, reason, process)
    }

    /// Notes a start refused because of `session`, and answers it with `reason` and the process
    /// that holds the session, when one is known.
    fn refuse(
        &self,
        request: &Identifier,
        session: &str,
        reason: &str,
        process: Option<u32>,
    ) -> HostMessage {
        self.diagnostics.record(
            "session.refused",
            &[
                ("session", Field::Code(session)),
                ("reason", Field::Code(reason)),
            ],
        );
        let Some(process) = process.map(|process| process.to_string()) else {
            return start_failed(request, reason);
        };
        messages::failed_with(
            request,
            RequestFailedMessageCode::SessionStartFailed,
            &[
                ("reason", Some(reason)),
                ("process", Some(process.as_str())),
            ],
        )
    }

    /// The sessions other session hosts claim, at most `NAMED_CLAIMED_SESSIONS`, for the core to
    /// count as running (`CLAIMED_SESSIONS`). Claims that cannot be read, or that are more than the
    /// core takes, are noted, and the core goes on knowing only the rest.
    pub(crate) async fn claimed_elsewhere(&self) -> Vec<String> {
        let claims = Arc::clone(&self.claims);
        let read = tokio::task::spawn_blocking(move || claims.elsewhere()).await;
        let Ok(Ok(mut digests)) = read else {
            self.diagnostics.record("claims.unread", &[]);
            return Vec::new();
        };
        if digests.len() > NAMED_CLAIMED_SESSIONS {
            let unnamed = Field::Number((digests.len() - NAMED_CLAIMED_SESSIONS) as u64);
            self.diagnostics
                .record("claims.unnamed", &[("sessions", unnamed)]);
            digests.truncate(NAMED_CLAIMED_SESSIONS);
        }
        digests
    }

    /// Releases the session's claim once the process `channel` started ends, unless a later
    /// process of the same session took the claim over.
    pub(crate) fn release_at_end(
        &self,
        session: &Identifier,
        channel: u32,
        handle: &SessionHandle,
    ) {
        let (claims, session, handle) = (
            Arc::clone(&self.claims),
            session.as_str().to_owned(),
            handle.clone(),
        );
        tokio::spawn(async move {
            handle.ended().await;
            let _ = tokio::task::spawn_blocking(move || {
                claims.release(&session, u64::from(channel));
            })
            .await;
        });
    }
}

fn opened(
    request: &Identifier,
    session: &Identifier,
    workspace: &Identifier,
    handle: &SessionHandle,
) -> HostMessage {
    let channel = NonZeroU64::new(u64::from(handle.channel)).unwrap_or(NonZeroU64::MIN);
    messages::opened(request, session, workspace, handle.mode, channel)
}
