//! What reaches the delivery worker, in order, and the turns it holds while the next program of the
//! session host is about to take over (session-host protocol, "Taking over in place"). A turn held
//! is neither given to a session nor reported, so whichever program goes on gives it once.

use std::collections::VecDeque;

use lervo_session_core::ports::{CoreCall, RoomDelivery, TurnReport};
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, watch};

use super::RoomWork;
use crate::native::Ask;

/// What the next program's delivery worker goes on from.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CarriedRoom {
    /// The deliveries sessions took, oldest first, with what became of each.
    pub(super) performed: Vec<(String, Option<TurnReport>)>,
    /// The turns that came while the sessions stood still, oldest first.
    pub(super) held: VecDeque<RoomDelivery>,
}

pub(super) struct Incoming {
    delivered: mpsc::UnboundedReceiver<RoomWork>,
    ask: watch::Receiver<Ask>,
    held: VecDeque<RoomDelivery>,
}

impl Incoming {
    pub(super) fn new(
        delivered: mpsc::UnboundedReceiver<RoomWork>,
        ask: watch::Receiver<Ask>,
        held: VecDeque<RoomDelivery>,
    ) -> Self {
        Self {
            delivered,
            ask,
            held,
        }
    }

    pub(super) fn held(&self) -> VecDeque<RoomDelivery> {
        self.held.clone()
    }

    /// The next work; none once nobody can send any. A turn waits while the sessions stand still.
    pub(super) async fn next(&mut self) -> Option<RoomWork> {
        loop {
            if *self.ask.borrow_and_update() == Ask::GoOn
                && let Some(delivery) = self.held.pop_front()
            {
                return Some(RoomWork::Deliver(delivery));
            }
            let work = tokio::select! {
                work = self.delivered.recv() => work?,
                asked = self.ask.changed() => {
                    asked.ok()?;
                    continue;
                }
            };
            match work {
                RoomWork::Deliver(delivery) | RoomWork::Call(CoreCall::Deliver(delivery))
                    if *self.ask.borrow() != Ask::GoOn =>
                {
                    self.held.push_back(delivery);
                }
                work => return Some(work),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use lervo_session_core::ports::RoomDelivery;
    use tokio::sync::{mpsc, watch};

    use super::{Incoming, RoomWork};
    use crate::native::Ask;

    fn turn(id: &str) -> RoomDelivery {
        RoomDelivery {
            delivery_id: id.to_owned(),
            workspace_id: "wsp_1".to_owned(),
            agent_id: "agt_arin".to_owned(),
            session_id: None,
            source_session_id: None,
            text: "go".to_owned(),
        }
    }

    async fn next_id(incoming: &mut Incoming) -> Option<String> {
        match incoming.next().await {
            Some(RoomWork::Deliver(delivery)) => Some(delivery.delivery_id),
            Some(RoomWork::Settled(id)) => Some(id),
            _ => None,
        }
    }

    #[tokio::test]
    async fn holds_turns_while_the_sessions_stand_still_and_gives_them_in_order_after() {
        let (work, delivered) = mpsc::unbounded_channel();
        let (ask, asked) = watch::channel(Ask::Stand);
        let mut incoming = Incoming::new(delivered, asked, VecDeque::from([turn("dlv_1")]));
        assert!(work.send(RoomWork::Deliver(turn("dlv_2"))).is_ok());
        assert!(work.send(RoomWork::Settled("dlv_0".to_owned())).is_ok());
        // Work that gives no turn passes; both turns wait.
        assert_eq!(next_id(&mut incoming).await.as_deref(), Some("dlv_0"));
        assert_eq!(incoming.held(), [turn("dlv_1"), turn("dlv_2")]);
        ask.send_replace(Ask::GoOn);
        assert_eq!(next_id(&mut incoming).await.as_deref(), Some("dlv_1"));
        assert_eq!(next_id(&mut incoming).await.as_deref(), Some("dlv_2"));
    }
}
