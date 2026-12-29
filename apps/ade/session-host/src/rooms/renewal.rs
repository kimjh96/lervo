//! Starting a session's provider again before its next turn because it runs on outdated settings
//! (ADR-1076). The session asks for it (`native::renewal`) and keeps what waits meanwhile.

use std::sync::Arc;
use std::time::Duration;

use lervo_session_core::ports::{CommandOutcome, Core, Launch, RENEWS_SESSION, ROOM_JOIN};
use serde_json::{Map, Value};

use crate::diagnostics::Field;
use crate::host::Host;
use crate::lifecycle::{Role, STOP_DEADLINE};
use crate::messages;
use crate::native::FirstInput;
use crate::session::{Command, Renewal};

/// How long the core may take to prepare the next start. The turn waits for it, and goes to the
/// provider that runs once it is over.
const PREPARE_DEADLINE: Duration = Duration::from_secs(20);

/// How a renewal went, as the diagnostics log names it.
mod outcome {
    pub(super) const RENEWED: &str = "renewed";
    /// The core failed to prepare the next launch, so the provider runs on.
    pub(super) const NOT_PREPARED: &str = "not_prepared";
    /// The core prepared none within `PREPARE_DEADLINE`, so the provider runs on.
    pub(super) const PREPARED_LATE: &str = "prepared_late";
    /// What the core prepared does not resume this session, so the provider runs on.
    pub(super) const NOT_RESUMED: &str = "not_resumed";
    /// The session got work meanwhile and runs on.
    pub(super) const OCCUPIED: &str = "occupied";
    /// The session ended by itself or by a stop, and nothing started in its place.
    pub(super) const ENDED: &str = "ended";
    /// The provider was asked to end and did not in time.
    pub(super) const NOT_ENDED: &str = "not_ended";
    /// The provider ended and the next one did not start.
    pub(super) const NOT_STARTED: &str = "not_started";
}

impl<C: Core> Host<C> {
    /// Starts the provider of `session`, which waits to give it a turn, again. The next start is
    /// prepared while the provider still runs, so a session that cannot start again goes on as it
    /// is, and the core resumes this very session whatever its transcript's size.
    pub(super) async fn renew(self: Arc<Self>, session: String) {
        let outcome = self.renewed(&session).await;
        self.diagnostics.record(
            "session.renewal",
            &[
                ("session", Field::Code(&session)),
                ("outcome", Field::Code(outcome)),
            ],
        );
        // What waits then goes to the provider that runs.
        if let Some(handle) = self.running_session(&session) {
            handle.send(Command::RunOn).await;
        }
    }

    async fn renewed(&self, session: &str) -> &'static str {
        let (launch, role) = match self.next_start(session).await {
            Ok(next) => next,
            Err(outcome) => return outcome,
        };
        let _serial = self.lifecycle.lock().await;
        self.registry().renewing = messages::identifier(session);
        let outcome = self.started_again(session, &launch, role).await;
        self.registry().renewing = None;
        outcome
    }

    /// Ends the provider of `session` and starts `launch` in its place, under the lifecycle lock.
    async fn started_again(&self, session: &str, launch: &Launch, role: Role) -> &'static str {
        let Some(handle) = self.running_session(session) else {
            return outcome::ENDED;
        };
        let left = match handle.give_way(STOP_DEADLINE).await {
            Renewal::Ended(left) => left,
            Renewal::Declined => return outcome::OCCUPIED,
            Renewal::Stopped => return outcome::ENDED,
            Renewal::Late => return outcome::NOT_ENDED,
        };
        // Nobody asked for this start, so its answer reaches nobody; the session's name serves.
        if let Some(request) = messages::identifier(session) {
            self.start_as(&request, launch, role, FirstInput::Other)
                .await;
        }
        // Handed over under the lock, so no turn that comes later is given first.
        match self.running_session(session) {
            Some(handle) => {
                left.go_on(&handle).await;
                outcome::RENEWED
            }
            None => {
                left.give_back(&self.room);
                outcome::NOT_STARTED
            }
        }
    }

    /// The launch that resumes `session`, and its role, or the outcome that says why there is none.
    async fn next_start(&self, session: &str) -> Result<(Launch, Role), &'static str> {
        let mut arguments = self.joining(Map::new()).await;
        arguments.insert(RENEWS_SESSION.to_owned(), Value::from(session));
        let joining = self.core.command(ROOM_JOIN, arguments);
        let CommandOutcome { launch, result } = tokio::time::timeout(PREPARE_DEADLINE, joining)
            .await
            .map_err(|_| outcome::PREPARED_LATE)?
            .map_err(|_| outcome::NOT_PREPARED)?;
        let resumes = launch.filter(|launch| {
            // Another session, or one that starts anew, is not this one going on.
            launch.session_id == session && launch.initial_input.is_none()
        });
        let launch = resumes.ok_or(outcome::NOT_RESUMED)?;
        Ok((launch, Role::of_join(&result)))
    }
}
