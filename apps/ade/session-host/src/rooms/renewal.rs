//! Starting a session's provider again before its next turn because it runs on outdated settings
//! (ADR-1076). The session asks for it (`native::renewal`) and keeps what waits meanwhile. A turn
//! delivered then stands behind what is handed over.

use std::sync::Arc;
use std::time::Duration;

use lervo_session_core::ports::{
    CommandOutcome, ConversationMode, Core, Launch, RENEWS_SESSION, ROOM_JOIN, RoomDelivery,
};
use serde_json::{Map, Value};

use crate::diagnostics::Field;
use crate::host::Host;
use crate::lifecycle::{Role, STOP_DEADLINE};
use crate::messages;
use crate::native::FirstInput;
use crate::registry::BetweenRuns;
use crate::session::{Command, Delivery, Renewal, SessionHandle};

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
    /// Gives the delivered turn to the session, behind what its renewal still hands over. False when
    /// the session cannot take it: its actor is gone, or it is a terminal session, which writes no
    /// delivered turn.
    pub(super) async fn hand(
        &self,
        session: &str,
        handle: &SessionHandle,
        delivery: &RoomDelivery,
        arrived: u64,
    ) -> bool {
        let Some(session) = messages::identifier(session) else {
            return false;
        };
        if handle.mode != ConversationMode::Native {
            return false;
        }
        let turn = Command::Deliver(Delivery {
            delivery_id: delivery.delivery_id.clone(),
            text: delivery.text.clone(),
            arrived,
        });
        let turn = self.registry().keep_for_next(&session, turn);
        match turn {
            Some(turn) => handle.send(turn).await,
            None => true,
        }
    }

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
        let Some(handle) = self.running_session(session) else {
            return outcome::ENDED;
        };
        // Nobody asked for the start, so its answer reaches nobody; the session's name serves.
        let Some(request) = messages::identifier(session) else {
            return outcome::ENDED;
        };
        self.registry().renewing = Some(BetweenRuns::new(request.clone(), &handle));
        let left = match handle.give_way(STOP_DEADLINE).await {
            Renewal::Ended(left) => Ok(left),
            Renewal::Declined => Err(outcome::OCCUPIED),
            Renewal::Stopped => Err(outcome::ENDED),
            Renewal::Late => Err(outcome::NOT_ENDED),
        };
        let next = if left.is_ok() {
            let start = self.start_silent(&request, &launch, role, FirstInput::Other);
            start.await.1
        } else {
            None
        };
        match (left, next.filter(SessionHandle::is_running)) {
            (Ok(mut left), Some(handle)) => {
                // Handed over at once, before what was kept is shown and its file saved. What comes
                // meanwhile is kept behind it, so no turn that comes later is given first.
                loop {
                    let kept = self.registry().kept_for_next(left.is_handed_over());
                    left.add(kept);
                    if left.is_handed_over() {
                        break;
                    }
                    left.hand_over(&handle).await;
                }
                left.go_on();
                self.show_kept(session, &handle).await;
                outcome::RENEWED
            }
            (Ok(mut left), None) => {
                left.add(self.keep_no_more());
                left.give_back(&self.room);
                outcome::NOT_STARTED
            }
            (Err(outcome), _) => {
                for turn in self.keep_no_more() {
                    turn.give_back(session, &self.room);
                }
                outcome
            }
        }
    }

    /// Keeps no turn for a next run any more, and answers those that were.
    fn keep_no_more(&self) -> Vec<Command> {
        let between = self.registry().renewing.take();
        between.map(|between| between.turns).unwrap_or_default()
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
