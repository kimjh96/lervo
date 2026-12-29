//! Deliveries between a conversation's agents (Lervo ADE rooms, "The core link and the session
//! host"): a native session's mention reaches the mentioned agent's session, which joins the
//! conversation first when it has none.

use std::sync::Arc;

use lervo_session_core::ports::{
    CLAIMED_SESSIONS, CommandOutcome, ConversationMode, Core, CoreCall, Launch, ROOM_JOIN,
    RUNNING_SESSIONS, RoomDelivery, Running, TurnOutcome, TurnReport,
};
use lervo_session_protocol::{HostMessage, Identifier};
use serde_json::{Map, Value};
use tokio::sync::{mpsc, oneshot};

use crate::diagnostics::Field;
use crate::host::Host;
use crate::images::Unnoted;
use crate::lifecycle::Role;
use crate::messages;
use crate::native::{FirstInput, Outcome};
use crate::session::{Command, Delivery, SessionHandle};
use crate::turns::Turns;
use crate::watch::CoreReach;

mod failures;
mod incoming;
mod performed;
mod renewal;
mod reports;
mod starts;

pub(crate) use incoming::CarriedRoom;
use incoming::Incoming;
use performed::Performed;
pub(crate) use reports::{MESSAGE, NOT_WRITTEN, OWNER_STOPPED, SESSION_ENDED};
use reports::{Reports, report_of, returned};
use starts::Starts;

/// Running sessions a `room.join` names, the newest first.
const NAMED_RUNNING_SESSIONS: usize = 256;

/// What a native session shares with its host: the delivery worker, the turns, and unkept images.
#[derive(Clone)]
pub(crate) struct Room {
    pub(crate) work: mpsc::UnboundedSender<RoomWork>,
    pub(crate) turns: Arc<Turns>,
    /// Images no session could keep or note, which `image.read` still answers for.
    pub(crate) unnoted: Arc<Unnoted>,
}

impl Room {
    /// Tells the delivery worker that `session` ended with `turn` unwritten. A stop since the turn
    /// arrived holds for it here as well, or the core would offer it again once the owner's next
    /// words lifted that stop.
    pub(crate) fn ended_before(&self, session: &str, turn: Delivery) {
        let stopped = self.turns.stopped_since(session, turn.arrived);
        let code = if stopped {
            OWNER_STOPPED
        } else {
            SESSION_ENDED
        };
        // The worker outlives every session; a host shutting down drops the note.
        let _ = self.work.send(RoomWork::Unwritten {
            delivery_id: turn.delivery_id,
            code: code.to_owned(),
        });
    }
}

/// What a native session, or the core itself, sends the delivery worker.
pub(crate) enum RoomWork {
    /// A turn one of the session's mentions set off, for another agent's session.
    Deliver(RoomDelivery),
    /// What the core says without being asked, such as a turn to start while no session writes.
    Call(CoreCall),
    /// A delivery whose turn the session wrote to its provider.
    Written {
        delivery_id: String,
        session: String,
    },
    /// A delivery the session took and did not write to its provider, and why: the owner stopped
    /// it, the session ended first, or the write failed. The worker forgets it, so it is
    /// performed when it is offered again.
    Unwritten { delivery_id: String, code: String },
    /// What became of a message of the owner's, by its `messageId`.
    Message(TurnReport),
    /// The core heard that nobody can tell whether a turn was written, so it may offer it anew.
    Settled(String),
    /// The session's next turn waits because its provider runs on outdated settings (ADR-1076).
    Renews(String),
    /// How the first finished turn of a session's run went, by session.
    FirstTurn { session: String, outcome: Outcome },
    /// The next program is about to take over and asks for what the worker goes on from. The
    /// worker keeps it too, should that program not start.
    HandOver(oneshot::Sender<CarriedRoom>),
}

/// Gives the delivered turn to the session. False when the session cannot take it: its actor is
/// gone, or it is a terminal session, which writes no delivered turn.
async fn hand(handle: &SessionHandle, delivery: &RoomDelivery, arrived: u64) -> bool {
    let turn = Command::Deliver(Delivery {
        delivery_id: delivery.delivery_id.clone(),
        text: delivery.text.clone(),
        arrived,
    });
    handle.mode == ConversationMode::Native && handle.send(turn).await
}

impl<C: Core> Host<C> {
    /// Performs the deliveries native sessions send, one at a time and in order, for as long as
    /// the host serves. A delivery a session took is ignored when it arrives again. One that
    /// failed, or that its session did not write, is tried again, because its agent never got
    /// the turn. It goes on from what the last program `carried`.
    pub(crate) async fn deliver_all(
        self: Arc<Self>,
        delivered: mpsc::UnboundedReceiver<RoomWork>,
        carried: CarriedRoom,
    ) {
        let mut performed = Performed::from_carried(carried.performed);
        let mut incoming = Incoming::new(delivered, self.ask.subscribe(), carried.held);
        let mut starts = Starts::default();
        let reports = Reports::new(Arc::clone(&self.core), self.room.clone());
        for left in self.room.turns.unheard() {
            performed.ended(report_of(&left));
        }
        while let Some(work) = incoming.next().await {
            let delivery = match work {
                RoomWork::Deliver(delivery) | RoomWork::Call(CoreCall::Deliver(delivery)) => {
                    delivery
                }
                RoomWork::Call(CoreCall::Unreachable(reason)) => {
                    self.watch.core_unreachable(CoreReach::Unreachable(reason));
                    continue;
                }
                RoomWork::Call(CoreCall::Reached) => {
                    self.watch.core_unreachable(CoreReach::Reached);
                    self.core_reached().await;
                    continue;
                }
                RoomWork::Call(CoreCall::Watching) => {
                    for unheard in self.room.turns.unheard() {
                        reports.send(report_of(&unheard));
                    }
                    continue;
                }
                RoomWork::Call(CoreCall::StopSaved(session)) => {
                    self.room.turns.stop_saved(&session).await;
                    continue;
                }
                RoomWork::Call(CoreCall::Reported(id)) => {
                    self.room.turns.settle(&id).await;
                    continue;
                }
                RoomWork::Call(CoreCall::Notice(notice)) => {
                    self.show_notice(notice).await;
                    continue;
                }
                RoomWork::Call(CoreCall::Lost) => {
                    self.core.wake();
                    continue;
                }
                RoomWork::Written {
                    delivery_id,
                    session,
                } => {
                    let report = TurnReport {
                        id: delivery_id,
                        session: Some(session),
                        outcome: TurnOutcome::Written,
                    };
                    performed.ended(report.clone());
                    reports.send(report);
                    continue;
                }
                RoomWork::Unwritten { delivery_id, code } => {
                    performed.forget(&delivery_id);
                    reports.send(returned(delivery_id, code));
                    continue;
                }
                RoomWork::Message(report) => {
                    reports.send(report);
                    continue;
                }
                RoomWork::Settled(delivery_id) => {
                    performed.forget(&delivery_id);
                    continue;
                }
                RoomWork::Renews(session) => {
                    // Beside the deliveries: another session's turn does not wait for this one.
                    tokio::spawn(Arc::clone(&self).renew(session));
                    continue;
                }
                RoomWork::FirstTurn { session, outcome } => {
                    self.first_turn(&mut starts, &session, outcome).await;
                    continue;
                }
                RoomWork::HandOver(asked) => {
                    let _ = asked.send(CarriedRoom {
                        performed: performed.carried(),
                        held: incoming.held(),
                    });
                    continue;
                }
            };
            if performed.contains(&delivery.delivery_id) {
                self.diagnostics.record(
                    "room.delivery_repeated",
                    &[("delivery", Field::Code(&delivery.delivery_id))],
                );
                // The core that offers it again did not hear what became of it.
                if let Some(report) = performed.report(&delivery.delivery_id) {
                    reports.send(report);
                }
                continue;
            }
            match self.deliver(&delivery).await {
                Ok(session) => {
                    performed.remember(&delivery.delivery_id);
                    starts.took(&session, &delivery);
                }
                Err(code) => {
                    self.report_failed(&delivery, code.clone()).await;
                    reports.send(returned(delivery.delivery_id, code));
                }
            }
        }
    }

    /// The sessions whose turn runs now. A terminal session does not say, so each that runs is
    /// one of which nobody can tell.
    pub(crate) fn running_turns(&self) -> Running {
        let registry = self.registry();
        let terminal =
            |handle: &SessionHandle| handle.mode == ConversationMode::Cli && handle.is_running();
        let unknown = registry
            .sessions
            .iter()
            .filter(|(_, handle)| terminal(handle))
            .map(|(session, _)| session.as_str().to_owned())
            .collect();
        Running {
            turns: self.room.turns.running(),
            unknown,
            unsaved_stops: self.room.turns.unsaved_stops(),
            messages: self.unheard_messages(),
        }
    }

    /// Tells every running session that the core answers.
    async fn core_reached(&self) {
        let running: Vec<SessionHandle> = {
            let registry = self.registry();
            let sessions = registry.sessions.values();
            sessions
                .filter(|handle| handle.is_running())
                .cloned()
                .collect()
        };
        for handle in running {
            handle.send(Command::CoreReached).await;
        }
    }

    /// `room.join`'s arguments with the sessions this host runs (`RUNNING_SESSIONS`). An agent
    /// may have several sessions in one conversation, and the join's launch names one of them:
    /// naming those that run lets the core answer with the agent's running session, which this
    /// host then reuses, instead of one that would start beside it. The sessions other hosts claim
    /// go with them (`CLAIMED_SESSIONS`).
    pub(crate) async fn joining(&self, mut arguments: Map<String, Value>) -> Map<String, Value> {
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
        let claimed = self.claimed_elsewhere().await;
        arguments.insert(CLAIMED_SESSIONS.to_owned(), Value::from(claimed));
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
        first_input: FirstInput,
    ) -> (HostMessage, bool) {
        let _serial = self.lifecycle.lock().await;
        let ran = self.running_session(&launch.session_id).is_some();
        let answer = self
            .start_as(request, launch, Role::Member, first_input)
            .await;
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
        // Kept before the session is asked for, so a stop meanwhile holds for the turn.
        let arrived = self.room.turns.arrived();
        if let Some(session) = delivery.session_id.as_deref() {
            self.refuse_stopped(session)?;
        }
        // A named session that ends before it takes the turn joins again below.
        if let Some(session) = delivery.session_id.as_deref()
            && let Some(handle) = self.running_session(session)
            && hand(&handle, delivery, arrived).await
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
        let arguments = self.joining(arguments).await;
        let unavailable = || "room_session_unavailable".to_owned();
        let (launch, result) = match self.core.command(ROOM_JOIN, arguments).await {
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
        self.refuse_stopped(&launch.session_id)?;
        // A new session starts from the delivered turn; a resumed one receives it.
        let resumed = launch.initial_input.is_none();
        let first_input = FirstInput::Delivery {
            delivery_id: delivery.delivery_id.clone(),
            arrived,
        };
        let request = messages::identifier(&delivery.delivery_id).ok_or_else(unavailable)?;
        let refusal = {
            let serial = self.lifecycle.lock().await;
            // The agent's session may already run, such as when it joined meanwhile or the owner
            // opened the conversation after the join: the core answered outside this lock, so
            // only a check under it tells whether the launch's input would reach the session.
            if let Some(handle) = self.running_session(&launch.session_id) {
                drop(serial);
                return hand(&handle, delivery, arrived)
                    .await
                    .then(|| launch.session_id.clone())
                    .ok_or_else(unavailable);
            }
            let role = Role::of_join(&result);
            let answer = self.start_as(&request, &launch, role, first_input).await;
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
        if resumed && !hand(&handle, delivery, arrived).await {
            return Err(unavailable());
        }
        Ok(launch.session_id)
    }

    /// Refuses a turn for a session the owner stopped, which would start its agent again. A core
    /// that takes no turn back would lose it.
    fn refuse_stopped(&self, session: &str) -> Result<(), String> {
        if self.core.takes_returns() && self.room.turns.is_stopped(session) {
            return Err(OWNER_STOPPED.to_owned());
        }
        Ok(())
    }
}
