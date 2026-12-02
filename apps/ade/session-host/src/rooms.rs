//! Deliveries between a conversation's agents (Lervo ADE rooms, "The core link and the session
//! host"): a native session's mention reaches the mentioned agent's session, which joins the
//! conversation first when it has none.

use std::sync::Arc;

use lervo_session_core::ports::{
    CommandOutcome, ConversationMode, Core, CoreCall, Launch, RUNNING_SESSIONS, RoomDelivery,
    Running, TurnOutcome, TurnReport,
};
use lervo_session_protocol::{HostMessage, Identifier};
use serde_json::{Map, Value};
use tokio::sync::mpsc;

use crate::diagnostics::Field;
use crate::host::Host;
use crate::lifecycle::Role;
use crate::messages;
use crate::native::{FirstInput, Outcome};
use crate::session::{Command, SessionHandle};
use crate::turns::{Entry, Phase, Turns};

mod failures;
mod performed;
mod reports;
mod starts;

use performed::Performed;
use reports::Reports;
use starts::Starts;

/// Running sessions a `room.join` names, the newest first.
const NAMED_RUNNING_SESSIONS: usize = 256;

/// What a native session holds of its host's delivery worker and turns.
#[derive(Clone)]
pub(crate) struct Room {
    pub(crate) work: mpsc::UnboundedSender<RoomWork>,
    pub(crate) turns: Arc<Turns>,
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
    /// How the first finished turn of a session's run went, by session.
    FirstTurn { session: String, outcome: Outcome },
}

/// Why a turn goes back while the owner stopped its agent.
pub(crate) const OWNER_STOPPED: &str = "owner_stopped";
/// Why nobody can tell whether a turn was written: the session host ended in between.
const CUT_OFF: &str = "cut_off";

/// Why a message goes back: it reached no provider.
pub(crate) const NOT_WRITTEN: &str = "message_not_written";
/// How the number of a message of the owner's starts; a turn's never does.
pub(crate) const MESSAGE: &str = "msg_";

/// What the core hears of a turn or message it may not have heard about.
fn report_of(entry: &Entry) -> TurnReport {
    let outcome = match entry.phase {
        Phase::Written => TurnOutcome::Written,
        Phase::Returned => TurnOutcome::Returned(NOT_WRITTEN.to_owned()),
        // Nothing else is left unheard.
        Phase::CutOff | Phase::Asking | Phase::Writing => TurnOutcome::Unknown(CUT_OFF.to_owned()),
    };
    let names = outcome == TurnOutcome::Written || entry.id.starts_with(MESSAGE);
    TurnReport {
        id: entry.id.clone(),
        session: names.then(|| entry.session.clone()),
        outcome,
    }
}

/// A turn that reached no provider, and why.
fn returned(id: String, code: String) -> TurnReport {
    TurnReport {
        id,
        session: None,
        outcome: TurnOutcome::Returned(code),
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
        let reports = Reports::new(Arc::clone(&self.core), self.room.clone());
        for left in self.room.turns.unheard() {
            performed.ended(report_of(&left));
        }
        while let Some(work) = delivered.recv().await {
            let delivery = match work {
                RoomWork::Deliver(delivery) | RoomWork::Call(CoreCall::Deliver(delivery)) => {
                    delivery
                }
                RoomWork::Call(CoreCall::Unreachable) => {
                    self.watch.core_unreachable(true);
                    continue;
                }
                RoomWork::Call(CoreCall::Reached) => {
                    self.watch.core_unreachable(false);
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
                RoomWork::FirstTurn { session, outcome } => {
                    self.first_turn(&mut starts, &session, outcome).await;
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

    /// Records how a session's run started. A session that failed at start shows one line in the
    /// conversation whose mention set it off.
    async fn first_turn(&self, starts: &mut Starts, session: &str, outcome: Outcome) {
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
        if let Some(failure) = starts.failed(session) {
            self.report_start_failed(&failure, reason).await;
        }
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
        if let Some(session) = delivery.session_id.as_deref() {
            self.refuse_stopped(session)?;
        }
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
        self.refuse_stopped(&launch.session_id)?;
        // A new session starts from the delivered turn; a resumed one receives it.
        let resumed = launch.initial_input.is_none();
        let first_input = FirstInput::Delivery(delivery.delivery_id.clone());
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
                Role::Lead
            } else {
                Role::Member
            };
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
        if resumed && !hand(&handle, delivery).await {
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
