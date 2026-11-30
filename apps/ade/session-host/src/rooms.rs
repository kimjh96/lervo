//! Deliveries between a conversation's agents (Lervo ADE rooms, "The core link and the session
//! host"): a native session's mention reaches the mentioned agent's session, which joins the
//! conversation first when it has none.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::sync::Arc;

use lervo_session_core::ports::{CommandOutcome, Core, RoomDelivery};
use lervo_session_core::transcript::NoticeValue;
use serde_json::{Map, Value};
use tokio::sync::mpsc;

use crate::diagnostics::Field;
use crate::host::Host;
use crate::lifecycle::Role;
use crate::messages;
use crate::session::{Command, SessionHandle};

/// Performed deliveries the worker remembers, the oldest forgotten first.
const REMEMBERED_DELIVERIES: usize = 1024;

/// The deliveries the worker performed, by `deliveryId`. The core cannot always tell whether the
/// session host read a delivery, so it may offer one again; the agent still gets the turn once.
/// The memory lasts as long as the session host runs.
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
}

impl<C: Core> Host<C> {
    /// Performs the deliveries native sessions send, one at a time and in order, for as long as
    /// the host serves. A delivery already performed is ignored when it arrives again; one that
    /// failed is tried again, because its agent never got the turn.
    pub(crate) async fn deliver_all(
        self: Arc<Self>,
        mut delivered: mpsc::UnboundedReceiver<RoomDelivery>,
    ) {
        let mut performed = Performed::default();
        while let Some(delivery) = delivered.recv().await {
            if performed.contains(&delivery.delivery_id) {
                self.diagnostics.record(
                    "room.delivery_repeated",
                    &[("delivery", Field::Code(&delivery.delivery_id))],
                );
                continue;
            }
            match self.deliver(&delivery).await {
                Ok(()) => performed.remember(&delivery.delivery_id),
                Err(code) => self.report_failed(&delivery, code).await,
            }
        }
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

    /// Gives the delivered turn to the agent's running session, or joins the agent first. A
    /// delivery that fails answers the code that names the cause best.
    async fn deliver(&self, delivery: &RoomDelivery) -> Result<(), String> {
        let deliver = |delivery: &RoomDelivery| Command::Deliver {
            delivery_id: delivery.delivery_id.clone(),
            text: delivery.text.clone(),
        };
        if let Some(handle) = delivery
            .session_id
            .as_deref()
            .and_then(|id| self.running_session(id))
        {
            handle.send(deliver(delivery)).await;
            return Ok(());
        }
        let mut arguments = Map::new();
        arguments.insert(
            "workspaceId".into(),
            Value::from(delivery.workspace_id.as_str()),
        );
        arguments.insert("agentId".into(), Value::from(delivery.agent_id.as_str()));
        arguments.insert("instruction".into(), Value::from(delivery.text.as_str()));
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
        // The agent's session may already run, such as when it joined meanwhile.
        if let Some(handle) = self.running_session(&launch.session_id) {
            handle.send(deliver(delivery)).await;
            return Ok(());
        }
        // A new session starts from the delivered turn; a resumed one receives it.
        let initial = launch
            .initial_input
            .is_some()
            .then(|| delivery.delivery_id.clone());
        let resumed = initial.is_none();
        let request = messages::identifier(&delivery.delivery_id).ok_or_else(unavailable)?;
        let refusal = {
            let _serial = self.lifecycle.lock().await;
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
        if resumed {
            handle.send(deliver(delivery)).await;
        }
        Ok(())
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
}
