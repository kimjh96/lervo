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
use serde_json::{Map, Value};

use crate::host::Host;
use crate::messages;
use crate::native::{self, ExitReport, FirstInput, IndexPlace};
use crate::session::{Command, SessionHandle};
use crate::start_failures::{native_failed, pty_failed, start_failed};
use crate::terminal;
use lervo_session_core::ports::{ConversationMode, Core, Launch};

/// How long a mode switch or a renewal waits for the running provider process to end. A native session kills
/// its provider 8 seconds after asking it to end, so this leaves room for that.
pub(crate) const STOP_DEADLINE: Duration = Duration::from_secs(10);

/// Whose session a launch starts: the workspace's own, or an agent's that joined its conversation
/// (Lervo ADE rooms).
pub(crate) enum Role {
    Lead,
    Member,
}

impl Role {
    /// The role `room.join`'s `result` names. The lead opens the conversation's own session, so the
    /// interface opening the conversation finds it running.
    pub(crate) fn of_join(result: &Map<String, Value>) -> Self {
        if result.get("lead") == Some(&Value::Bool(true)) {
            Self::Lead
        } else {
            Self::Member
        }
    }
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

    /// Starts `launch` in its role while the caller holds the lifecycle lock, and shows what was
    /// kept for its conversation.
    pub(crate) async fn start_as(
        &self,
        request: &Identifier,
        launch: &Launch,
        role: Role,
        first_input: FirstInput,
    ) -> HostMessage {
        let (answer, started) = self.start_silent(request, launch, role, first_input).await;
        if let Some(handle) = started {
            self.show_kept(&launch.session_id, &handle).await;
        }
        answer
    }

    /// Starts `launch` as `start_as` does, without what was kept for its conversation, and answers
    /// the session this started. Anyone who finds the session may give it a turn from its
    /// registration on, and nothing waits between that and the return, so a caller that has turns
    /// for it gives them first.
    pub(crate) async fn start_silent(
        &self,
        request: &Identifier,
        launch: &Launch,
        role: Role,
        first_input: FirstInput,
    ) -> (HostMessage, Option<SessionHandle>) {
        let (Some(session), Some(workspace)) = (
            messages::identifier(&launch.session_id),
            messages::identifier(&launch.workspace_id),
        ) else {
            return (
                messages::failed(request, RequestFailedMessageCode::WorkspaceStartFailed),
                None,
            );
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
                return (opened(request, &session, &workspace, running), None);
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
            return (refused, None);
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
                return (refused, None);
            }
        };
        if let Some(continues) = continues.clone() {
            self.carry(&session, &launch.workspace_id, continues).await;
        }
        let started = match launch.mode {
            ConversationMode::Cli => {
                self.note_terminal(&session).await;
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
            Ok(started) => {
                let handle = started.handle.clone();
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
                match role {
                    Role::Lead => {
                        self.registry().insert(workspace, session, handle.clone());
                    }
                    Role::Member => self.registry().insert_member(session, handle.clone()),
                }
                started.go_on();
                (message, Some(handle))
            }
            Err(failure) => {
                self.claims.release(session.as_str(), u64::from(channel));
                (failure, None)
            }
        }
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
