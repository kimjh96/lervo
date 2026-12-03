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
use crate::holders;
use crate::host::Host;
use crate::messages;
use crate::native::{self, ExitReport, FirstInput, IndexPlace};
use crate::session::{Command, SessionHandle};
use crate::start_failures::{native_failed, pty_failed, start_failed};
use crate::terminal;
use lervo_session_core::ports::{ConversationMode, Core, Launch};
use lervo_session_core::transcript::{Content, Input};

/// Transcript items in one `transcript.read` page.
const TRANSCRIPT_PAGE: u64 = 500;
/// A transcript larger than this is not read whole, and the index stays as it is.
const MAX_TRANSCRIPT_ITEMS: usize = 100_000;
const MAX_TRANSCRIPT_TEXT_BYTES: usize = 64 * 1024 * 1024;

/// How long a mode switch waits for the running provider process to end. A native session kills
/// its provider 8 seconds after asking it to end, so this leaves room for that.
const STOP_DEADLINE: Duration = Duration::from_secs(10);

/// The `reason` of a `session_start_failed` for a session another session host runs.
const HELD_ELSEWHERE: &str = "session_held_elsewhere";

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
        match self.core.open(workspace.as_str(), mode).await {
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
    fn exit_report(&self, session: &Identifier) -> ExitReport {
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
            .claim(request, &session, channel, &launch.program)
            .await
        {
            return refused;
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
                    self.transcript(&launch.workspace_id).await
                } else {
                    None
                };
                let on_exit = self.exit_report(&session);
                let (launch, session) = (launch.clone(), session.clone());
                let decoder = self.core.decoder(&launch);
                let place = IndexPlace {
                    root: self.indexes.clone(),
                    in_use,
                };
                tokio::task::spawn_blocking(move || {
                    native::prepare(&launch, session, channel, decoder, &place, transcript)
                })
                .await
                .map_err(|_| start_failed(request, "task_failed"))
                .and_then(|prepared| prepared.map_err(|error| native_failed(request, &error)))
                .map(|prepared| {
                    prepared.start(self.watch.clone(), on_exit, self.room.clone(), first_input)
                })
            }
        };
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
    /// nothing starts. A claim the system cannot record lets the start go on, as before claims.
    async fn claim(
        &self,
        request: &Identifier,
        session: &Identifier,
        channel: u32,
        program: &str,
    ) -> Result<(), HostMessage> {
        let claims = Arc::clone(&self.claims);
        let claimed = session.as_str().to_owned();
        let outcome =
            tokio::task::spawn_blocking(move || claims.claim(&claimed, u64::from(channel))).await;
        match outcome {
            Ok(Ok(())) => {
                self.check_process_table(request, session, channel, program)
                    .await
            }
            Ok(Err(ClaimError::Held)) => {
                self.diagnostics.record(
                    "session.refused",
                    &[
                        ("session", Field::Code(session.as_str())),
                        ("reason", Field::Code(HELD_ELSEWHERE)),
                    ],
                );
                Err(start_failed(request, HELD_ELSEWHERE))
            }
            Ok(Err(ClaimError::Io(_))) | Err(_) => {
                self.diagnostics.record(
                    "claim.unavailable",
                    &[("session", Field::Code(session.as_str()))],
                );
                Ok(())
            }
        }
    }

    /// The second layer behind the claim: a process that holds the session without a claim, such
    /// as a terminal's `claude --resume` or a session host from before claims, still refuses the
    /// start with `session_held_elsewhere`, naming that process. This host's own children are
    /// left out, and a holder gets the stop grace to end (ADE sessions, "One process per
    /// session"). A process table that cannot be read refuses nothing.
    async fn check_process_table(
        &self,
        request: &Identifier,
        session: &Identifier,
        channel: u32,
        program: &str,
    ) -> Result<(), HostMessage> {
        let (program, held) = (program.to_owned(), session.as_str().to_owned());
        let holder = tokio::task::spawn_blocking(move || holders::lasting_holder(&program, &held))
            .await
            .ok()
            .flatten();
        let Some(process) = holder else {
            return Ok(());
        };
        self.claims.release(session.as_str(), u64::from(channel));
        self.diagnostics.record(
            "session.refused",
            &[
                ("session", Field::Code(session.as_str())),
                ("reason", Field::Code(HELD_ELSEWHERE)),
            ],
        );
        let process = process.to_string();
        Err(messages::failed_with(
            request,
            RequestFailedMessageCode::SessionStartFailed,
            &[
                ("reason", Some(HELD_ELSEWHERE)),
                ("process", Some(process.as_str())),
            ],
        ))
    }

    /// Releases the session's claim once the process `channel` started ends, unless a later
    /// process of the same session took the claim over.
    fn release_at_end(&self, session: &Identifier, channel: u32, handle: &SessionHandle) {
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

impl<C: Core> Host<C> {
    /// The provider transcript of the workspace's session, read page by page, or `None` when it
    /// cannot be read whole within its bounds; the index then stays as it is.
    async fn transcript(&self, workspace: &str) -> Option<Vec<Input>> {
        let mut items = Vec::new();
        let mut bytes = 0;
        loop {
            let page = self
                .core
                .transcript(workspace, items.len() as u64, TRANSCRIPT_PAGE)
                .await
                .ok()?;
            let ended = page.complete || page.items.is_empty();
            for item in page.items {
                bytes += text_bytes(&item);
                items.push(item);
            }
            if items.len() > MAX_TRANSCRIPT_ITEMS || bytes > MAX_TRANSCRIPT_TEXT_BYTES {
                return None;
            }
            if ended {
                return Some(items);
            }
        }
    }
}

fn text_bytes(input: &Input) -> usize {
    match input {
        Input::Item {
            content:
                Content::UserMessage { text, .. }
                | Content::AgentMessage(text)
                | Content::Question { text, .. },
            ..
        } => text.len(),
        _ => 0,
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
