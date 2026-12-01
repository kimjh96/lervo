//! Deliveries between a conversation's agents (Lervo ADE rooms, "The core link and the session
//! host"): a native session's mention reaches the mentioned agent's session, which joins the
//! conversation first when it has none.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::sync::Arc;

use lervo_session_core::ports::{
    CommandOutcome, ConversationMode, Core, Launch, RUNNING_SESSIONS, RoomDelivery,
};
use lervo_session_core::transcript::NoticeValue;
use lervo_session_protocol::{HostMessage, Identifier};
use serde_json::{Map, Value};
use tokio::sync::mpsc;

use crate::diagnostics::Field;
use crate::host::Host;
use crate::lifecycle::Role;
use crate::messages;
use crate::native::Outcome;
use crate::session::{Command, SessionHandle};

mod starts;

use starts::{StartFailure, Starts};

/// The room line's `stage` for an agent whose session failed at start.
const STAGE_START: &str = "start";

/// Running sessions a `room.join` names, the newest first.
const NAMED_RUNNING_SESSIONS: usize = 256;

/// Performed deliveries the worker remembers, the oldest forgotten first.
const REMEMBERED_DELIVERIES: usize = 1024;

/// What a native session sends the delivery worker.
pub(crate) enum RoomWork {
    /// A turn one of the session's mentions set off, for another agent's session.
    Deliver(RoomDelivery),
    /// A delivery the session took and did not write to its provider, by `deliveryId`: the
    /// session ended first, or the write failed. The worker forgets it, so it is performed when
    /// it is offered again.
    Unwritten(String),
    /// How the first finished turn of a session's run went, by session.
    FirstTurn { session: String, outcome: Outcome },
}

/// The deliveries a session took, by `deliveryId`. The core cannot always tell whether the
/// session host read a delivery, so it may offer one again; the agent still gets the turn once.
/// A delivery no session took, or one its session reports as unwritten, is not remembered. The
/// memory lasts as long as the session host runs.
#[derive(Default)]
struct Performed {
    order: VecDeque<String>,
    known: HashSet<String>,
}

impl Performed {
    fn contains(&self, delivery_id: &str) -> bool {
        self.known.contains(delivery_id)
    }

    fn remember(&mut self, delivery_id: &str) {
        if !self.known.insert(delivery_id.to_owned()) {
            return;
        }
        self.order.push_back(delivery_id.to_owned());
        if self.order.len() > REMEMBERED_DELIVERIES
            && let Some(oldest) = self.order.pop_front()
        {
            self.known.remove(&oldest);
        }
    }

    fn forget(&mut self, delivery_id: &str) {
        if self.known.remove(delivery_id) {
            self.order.retain(|known| known != delivery_id);
        }
    }
}

/// Gives the delivered turn to the session. False when the session cannot take it: its actor is
/// gone, or it is a terminal session, which writes no delivered turn.
async fn hand(handle: &SessionHandle, delivery: &RoomDelivery) -> bool {
    let turn = Command::Deliver {
        delivery_id: delivery.delivery_id.clone(),
        text: delivery.text.clone(),
    };
    handle.mode == ConversationMode::Native && handle.send(turn).await
}

impl<C: Core> Host<C> {
    /// Performs the deliveries native sessions send, one at a time and in order, for as long as
    /// the host serves. A delivery a session took is ignored when it arrives again. One that
    /// failed, or that its session did not write, is tried again, because its agent never got
    /// the turn.
    pub(crate) async fn deliver_all(
        self: Arc<Self>,
        mut delivered: mpsc::UnboundedReceiver<RoomWork>,
    ) {
        let mut performed = Performed::default();
        let mut starts = Starts::default();
        while let Some(work) = delivered.recv().await {
            let delivery = match work {
                RoomWork::Deliver(delivery) => delivery,
                RoomWork::Unwritten(delivery_id) => {
                    performed.forget(&delivery_id);
                    continue;
                }
                RoomWork::FirstTurn { session, outcome } => {
                    self.first_turn(&mut starts, &mut performed, &session, outcome)
                        .await;
                    continue;
                }
            };
            if performed.contains(&delivery.delivery_id) {
                self.diagnostics.record(
                    "room.delivery_repeated",
                    &[("delivery", Field::Code(&delivery.delivery_id))],
                );
                continue;
            }
            // A turn the agent's failing sessions already took waits for a new mention.
            if starts.holds(&delivery) {
                self.diagnostics.record(
                    "room.delivery_held",
                    &[("delivery", Field::Code(&delivery.delivery_id))],
                );
                continue;
            }
            match self.deliver(&delivery).await {
                Ok(session) => {
                    performed.remember(&delivery.delivery_id);
                    starts.took(&session, &delivery);
                }
                Err(code) => self.report_failed(&delivery, code).await,
            }
        }
    }

    /// Records how a session's first finished turn went. A session that failed at start ends
    /// the turns it took, which are tried again when offered until its agent is held, and shows
    /// one line in the conversation that mentioned the agent.
    async fn first_turn(
        &self,
        starts: &mut Starts,
        performed: &mut Performed,
        session: &str,
        outcome: Outcome,
    ) {
        let reason = match outcome {
            Outcome::Succeeded => {
                starts.succeeded(session);
                return;
            }
            Outcome::Failed(reason) => reason,
        };
        self.diagnostics.record(
            "session.start_failed",
            &[
                ("session", Field::Code(session)),
                ("reason", Field::Code(&reason)),
            ],
        );
        let Some(failure) = starts.failed(session) else {
            return;
        };
        for delivery in &failure.deliveries {
            performed.forget(delivery);
        }
        self.report_start_failed(&failure, reason).await;
    }

    /// `room.join`'s arguments with the sessions this host runs (`RUNNING_SESSIONS`). An agent
    /// may have several sessions in one conversation, and the join's launch names one of them:
    /// naming those that run lets the core answer with the agent's running session, which this
    /// host then reuses, instead of one that would start beside it.
    pub(crate) fn joining(&self, mut arguments: Map<String, Value>) -> Map<String, Value> {
        let mut running: Vec<(u32, String)> = self
            .registry()
            .sessions
            .iter()
            .filter(|(_, handle)| handle.is_running())
            .map(|(session, handle)| (handle.channel, session.as_str().to_owned()))
            .collect();
        // Channels only grow, so the highest belong to the newest sessions.
        running.sort_by_key(|(channel, _)| std::cmp::Reverse(*channel));
        running.truncate(NAMED_RUNNING_SESSIONS);
        let sessions = running.into_iter().map(|(_, session)| Value::from(session));
        arguments.insert(RUNNING_SESSIONS.to_owned(), sessions.collect());
        arguments
    }

    /// Starts the session of an agent that joins a conversation through the interface's
    /// `room.join`, such as one the owner mentions or one the interface reopens, beside the
    /// workspace's own session. Also answers whether a new process started from the launch's
    /// initial input. It did not when
    /// the launch's session already ran, which the join then only names, or when the launch
    /// resumes a session and carries no input.
    pub(crate) async fn start_joined(
        &self,
        request: &Identifier,
        launch: &Launch,
    ) -> (HostMessage, bool) {
        let _serial = self.lifecycle.lock().await;
        let ran = self.running_session(&launch.session_id).is_some();
        let role = Role::Member {
            initial_delivery: None,
        };
        let answer = self.start_as(request, launch, role).await;
        (answer, !ran && launch.initial_input.is_some())
    }

    /// The session's handle while its provider process runs.
    fn running_session(&self, session: &str) -> Option<SessionHandle> {
        let session = messages::identifier(session)?;
        self.registry()
            .sessions
            .get(&session)
            .filter(|handle| handle.is_running())
            .cloned()
    }

    /// Gives the delivered turn to the agent's running session, or joins the agent first, and
    /// answers the session that took it. A delivery that fails answers the code that names the
    /// cause best.
    async fn deliver(&self, delivery: &RoomDelivery) -> Result<String, String> {
        // A named session that ends before it takes the turn joins again below.
        if let Some(session) = delivery.session_id.as_deref()
            && let Some(handle) = self.running_session(session)
            && hand(&handle, delivery).await
        {
            return Ok(session.to_owned());
        }
        let mut arguments = Map::new();
        arguments.insert(
            "workspaceId".into(),
            Value::from(delivery.workspace_id.as_str()),
        );
        arguments.insert("agentId".into(), Value::from(delivery.agent_id.as_str()));
        arguments.insert("instruction".into(), Value::from(delivery.text.as_str()));
        let arguments = self.joining(arguments);
        let unavailable = || "room_session_unavailable".to_owned();
        let (launch, result) = match self.core.command("room.join", arguments).await {
            Ok(CommandOutcome {
                launch: Some(launch),
                result,
            }) => (launch, result),
            Ok(_) => return Err(unavailable()),
            // The core's own code, such as `mention_target_inactive`, names the cause best.
            Err(failure) => {
                return Err(failure
                    .core_code
                    .clone()
                    .or_else(|| failure.reason.map(str::to_owned))
                    .unwrap_or_else(unavailable));
            }
        };
        // A new session starts from the delivered turn; a resumed one receives it.
        let initial = launch
            .initial_input
            .is_some()
            .then(|| delivery.delivery_id.clone());
        let resumed = initial.is_none();
        let request = messages::identifier(&delivery.delivery_id).ok_or_else(unavailable)?;
        let refusal = {
            let serial = self.lifecycle.lock().await;
            // The agent's session may already run, such as when it joined meanwhile or the owner
            // opened the conversation after the join: the core answered outside this lock, so
            // only a check under it tells whether the launch's input would reach the session.
            if let Some(handle) = self.running_session(&launch.session_id) {
                drop(serial);
                return hand(&handle, delivery)
                    .await
                    .then(|| launch.session_id.clone())
                    .ok_or_else(unavailable);
            }
            // The lead of a conversation it started opens the conversation's own session, so the
            // interface opening it finds it running.
            let role = if result.get("lead") == Some(&Value::Bool(true)) {
                Role::Lead {
                    initial_delivery: initial,
                }
            } else {
                Role::Member {
                    initial_delivery: initial,
                }
            };
            let answer = self.start_as(&request, &launch, role).await;
            messages::failure_reason(&answer)
        };
        let Some(handle) = self.running_session(&launch.session_id) else {
            // A reason, such as `session_held_elsewhere`, names the cause best.
            return Err(refusal.unwrap_or_else(unavailable));
        };
        self.diagnostics.record(
            "room.joined",
            &[("session", Field::Code(&launch.session_id))],
        );
        if resumed && !hand(&handle, delivery).await {
            return Err(unavailable());
        }
        Ok(launch.session_id)
    }

    /// Records a delivery that failed and shows it as a line in the session whose mention set it
    /// off.
    async fn report_failed(&self, delivery: &RoomDelivery, code: String) {
        self.diagnostics
            .record("room.delivery_failed", &[("code", Field::Code(&code))]);
        let source = delivery
            .source_session_id
            .as_deref()
            .and_then(|id| self.running_session(id));
        if let Some(source) = source {
            let parameters = BTreeMap::from([("code".to_owned(), NoticeValue::Text(code))]);
            source
                .send(Command::Notice {
                    code: "room_delivery_failed".to_owned(),
                    parameters,
                })
                .await;
        }
    }

    /// Shows an agent's session that failed at start as one `room_delivery_failed` line in the
    /// session whose mention set off its first turn, with the agent, the provider's reason as
    /// `code`, the failures in a row, and whether its turns wait for a new mention. An interface
    /// that knows no `stage` shows the code as any failed delivery's.
    async fn report_start_failed(&self, failure: &StartFailure, reason: String) {
        let source = failure
            .source_session_id
            .as_deref()
            .and_then(|id| self.running_session(id));
        let Some(source) = source else {
            return;
        };
        let parameters = BTreeMap::from([
            ("code".to_owned(), NoticeValue::Text(reason)),
            (
                "stage".to_owned(),
                NoticeValue::Text(STAGE_START.to_owned()),
            ),
            (
                "agentId".to_owned(),
                NoticeValue::Text(failure.agent_id.clone()),
            ),
            (
                "attempts".to_owned(),
                NoticeValue::Integer(i64::from(failure.attempts)),
            ),
            ("held".to_owned(), NoticeValue::Flag(failure.held)),
        ]);
        source
            .send(Command::Notice {
                code: "room_delivery_failed".to_owned(),
                parameters,
            })
            .await;
    }
}

#[cfg(test)]
mod tests {
    use super::{Performed, REMEMBERED_DELIVERIES};

    #[test]
    fn remembers_a_bounded_number_of_deliveries_and_forgets_the_oldest() {
        let mut performed = Performed::default();
        for number in 0..=REMEMBERED_DELIVERIES {
            performed.remember(&format!("dlv_{number}"));
            performed.remember(&format!("dlv_{number}"));
        }
        assert!(!performed.contains("dlv_0"));
        assert!(performed.contains("dlv_1"));
        assert!(performed.contains(&format!("dlv_{REMEMBERED_DELIVERIES}")));
        assert_eq!(performed.order.len(), REMEMBERED_DELIVERIES);
        assert_eq!(performed.known.len(), REMEMBERED_DELIVERIES);
    }

    #[test]
    fn forgets_a_delivery_its_session_did_not_write() {
        let mut performed = Performed::default();
        performed.remember("dlv_written");
        performed.remember("dlv_waiting");
        performed.forget("dlv_waiting");
        performed.forget("dlv_unknown");
        assert!(performed.contains("dlv_written"));
        assert!(!performed.contains("dlv_waiting"));
        assert_eq!(performed.order, ["dlv_written"]);
    }
}
