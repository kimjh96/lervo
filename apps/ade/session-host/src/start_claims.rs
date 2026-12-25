//! The claims a start takes, and the starts they refuse: a session that another session host or
//! another process runs gets no second process, and no new session starts beside it (ADR-0963).

use std::sync::Arc;

use lervo_session_core::ports::Core;
use lervo_session_protocol::{HostMessage, Identifier, RequestFailedMessageCode};

use crate::claims::ClaimError;
use crate::diagnostics::Field;
use crate::holders::{TableUnread, lasting_holder};
use crate::host::Host;
use crate::messages;
use crate::session::SessionHandle;
use crate::start_failures::start_failed;

/// The `reason` of a `session_start_failed` for a session another session host runs.
const HELD_ELSEWHERE: &str = "session_held_elsewhere";

/// The `reason` of a `session_start_failed` for a new session whose earlier one may still run,
/// because the process table could not be read.
const PROCESSES_UNREAD: &str = "session_processes_unread";

/// The `reason` of a `session_start_failed` for a new session whose earlier one runs in this host.
const CONTINUED_RUNS: &str = "continued_session_runs";

/// The most sessions other hosts claim that a request names; the core ignores a longer list.
const NAMED_CLAIMED_SESSIONS: usize = 256;

impl<C: Core> Host<C> {
    /// Claims the provider session for the process `channel` starts. A session another session
    /// host runs refuses with `session_start_failed` and the reason `session_held_elsewhere`, and
    /// nothing starts. So does one a process holds without a claim, such as a terminal's
    /// `claude --resume` (ADE sessions, "One process per session"). A process table that cannot
    /// be read refuses nothing.
    pub(crate) async fn claim(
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
    /// and names it for the release after. The core takes that session for one at rest from what it
    /// was told, which misses a provider that outlived a killed session host, a terminal's
    /// `claude --resume`, and a claim past `NAMED_CLAIMED_SESSIONS`. One that still runs refuses the
    /// start as `claim` does, and so does a process table that cannot be read: the successor would
    /// run beside it. One that runs here refuses it too, and keeps its claim: the core plans the
    /// successor from the records session hosts share, so another host's launch can have put it
    /// there while this host runs the earlier session.
    pub(crate) async fn claim_continued<'launch>(
        &self,
        request: &Identifier,
        session: &str,
        channel: u32,
        program: &str,
        continued: Option<&'launch str>,
    ) -> Result<Option<&'launch str>, HostMessage> {
        let Some(continued) = continued.filter(|continued| *continued != session) else {
            return Ok(None);
        };
        if messages::identifier(continued).is_some_and(|continued| self.runs(&continued)) {
            return Err(self.refuse(request, continued, CONTINUED_RUNS, None));
        }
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
