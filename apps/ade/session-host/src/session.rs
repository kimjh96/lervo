//! What every session actor shares: its commands, its handle, and the fan-out of sequenced
//! updates to subscribers. Each actor alone owns its session's state, so no lock guards it (ADE
//! convention, "Encapsulation").

use std::num::NonZeroU64;
use std::sync::Arc;
use std::time::Duration;

use lervo_session_core::sequence::SequenceCounter;
use lervo_session_core::signals::{BackgroundCounts, Signals};

use crate::signals::BackgroundHold;
use lervo_session_core::status::{SessionEvent, SessionStatus};
use lervo_session_protocol::{HostMessage, Identifier};
use tokio::sync::{mpsc, watch};

use crate::messages;
use crate::native::Brake;
use crate::subscriber::{Subscriber, encoded};
use lervo_session_core::ports::ConversationMode;

/// How long an ended session still answers attaches and ranges before its actor exits. After
/// that, `session.open` starts the session again.
pub(crate) const ENDED_RETENTION: Duration = Duration::from_secs(10 * 60);
/// Ended sessions retained at once; opening a session releases the oldest beyond this.
pub(crate) const MAX_RETAINED_ENDED: usize = 32;
const COMMAND_QUEUE: usize = 64;

mod command;

pub(crate) use command::{Command, Range, Reply};

/// Where a session reports each status change for connections that watch every session.
pub(crate) type StatusSink = crate::watch::WatchSender;

/// Where a session's provider process is, as its actor alone writes it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Run {
    /// It runs with work the session host must not end: a turn, a question for the person, a
    /// delivered turn that waits, what the owner wrote during a stop, or background work within its
    /// hold. A session is here from its start until it says otherwise, and a terminal session,
    /// which never tells, stays here while it runs.
    Occupied,
    /// It runs with none of that work.
    Free,
    /// It ended.
    Ended,
}

/// A handle that sends commands to a session's actor.
#[derive(Clone)]
pub(crate) struct SessionHandle {
    pub(crate) mode: ConversationMode,
    /// The terminal channel `session.opened` assigned. Native sessions do not use it.
    pub(crate) channel: u32,
    commands: mpsc::Sender<Command>,
    /// Where the provider process is; the actor alone writes it.
    run: watch::Receiver<Run>,
    /// The way a stop takes to a native session's provider.
    brake: Option<Brake>,
}

impl SessionHandle {
    /// A handle, the receiving end its actor reads, and the sender that reports the end.
    pub(crate) fn new(
        mode: ConversationMode,
        channel: u32,
    ) -> (Self, mpsc::Receiver<Command>, watch::Sender<Run>) {
        let (commands, receiver) = mpsc::channel(COMMAND_QUEUE);
        let (run_sender, run) = watch::channel(Run::Occupied);
        let handle = Self {
            mode,
            channel,
            commands,
            run,
            brake: None,
        };
        (handle, receiver, run_sender)
    }

    /// The handle of a session whose provider a stop reaches through `brake`.
    pub(crate) fn with_brake(mut self, brake: Brake) -> Self {
        self.brake = Some(brake);
        self
    }

    /// The way a stop takes to a native session's provider.
    pub(crate) fn brake(&self) -> Option<Brake> {
        self.brake.clone()
    }

    /// Sends a command. Returns `false` once the actor is gone.
    pub(crate) async fn send(&self, command: Command) -> bool {
        self.commands.send(command).await.is_ok()
    }

    /// Ends an ended session's retention. A lingering actor reads its queue at once, so a full
    /// queue only delays the release to the next `session.open`.
    pub(crate) fn release(&self) {
        let _ = self.commands.try_send(Command::Release);
    }

    /// Whether the provider process still runs.
    pub(crate) fn is_running(&self) -> bool {
        *self.run.borrow() != Run::Ended && !self.commands.is_closed()
    }

    /// Whether the provider process runs with work the session host must not end (`Run`).
    pub(crate) fn is_occupied(&self) -> bool {
        *self.run.borrow() == Run::Occupied && !self.commands.is_closed()
    }

    /// Whether the actor exited.
    pub(crate) fn is_gone(&self) -> bool {
        self.commands.is_closed()
    }

    /// Waits until the provider process ended, at most `deadline`. Returns whether it ended.
    pub(crate) async fn ended_within(&self, deadline: Duration) -> bool {
        tokio::time::timeout(deadline, self.ended()).await.is_ok()
    }

    /// Waits until the provider process ended.
    pub(crate) async fn ended(&self) {
        let mut run = self.run.clone();
        // A dropped sender means the actor exited, so the process ended too.
        let _ = run.wait_for(|run| *run == Run::Ended).await;
    }
}

/// A session's status, its one sequence counter, and its subscribers.
pub(crate) struct Fanout {
    session: Identifier,
    status: SessionStatus,
    /// The sequence at which the status, its activity, or its background work last changed.
    status_at: u64,
    /// What the turn does and the work the provider left running, which the status carries.
    signals: Signals,
    /// How long that work keeps the session from resting.
    hold: BackgroundHold,
    sequences: SequenceCounter,
    subscribers: Vec<Subscriber>,
    run: watch::Sender<Run>,
    watchers: StatusSink,
}

impl Fanout {
    pub(crate) fn new(session: Identifier, run: watch::Sender<Run>, watchers: StatusSink) -> Self {
        Self {
            session,
            status: SessionStatus::Starting,
            status_at: 0,
            signals: Signals::default(),
            hold: BackgroundHold::default(),
            sequences: SequenceCounter::new(),
            subscribers: Vec::new(),
            run,
            watchers,
        }
    }

    pub(crate) fn session(&self) -> &Identifier {
        &self.session
    }

    /// The next sequence for a message that changes state.
    pub(crate) fn next_sequence(&mut self) -> NonZeroU64 {
        self.sequences.advance()
    }

    /// The last sequence sent, for messages that repeat state to one subscriber.
    pub(crate) fn last_sequence(&self) -> NonZeroU64 {
        NonZeroU64::new(self.sequences.last()).unwrap_or(NonZeroU64::MIN)
    }

    /// Applies `event` and reports the new status. An out-of-order event keeps the status.
    pub(crate) fn change(&mut self, event: SessionEvent) {
        let Ok(next) = self.status.apply(event) else {
            return;
        };
        self.status = next;
        if next.is_ended() {
            self.run.send_replace(Run::Ended);
        }
        self.report_status();
    }

    /// Says whether the provider runs with work the session host must not end. An ended session
    /// stays ended.
    pub(crate) fn occupied(&self, occupied: bool) {
        let next = if occupied { Run::Occupied } else { Run::Free };
        self.run.send_if_modified(|run| {
            let changes = *run != Run::Ended && *run != next;
            if changes {
                *run = next;
            }
            changes
        });
    }

    /// Applies `change` to the session's activity and background work, and reports the status
    /// again when what it carries changed. A session that ended carries neither.
    pub(crate) fn signal(&mut self, change: impl FnOnce(&mut Signals) -> bool) {
        let changed = change(&mut self.signals);
        self.hold.follow(&self.signals, tokio::time::Instant::now());
        if changed && !self.status.is_ended() {
            self.report_status();
        }
    }

    /// Whether work the provider runs in the background keeps the session from resting now: for at
    /// most `BACKGROUND_HOLD` from its newest task's start, and `UNCONFIRMED_HOLD` once its report
    /// is unconfirmed.
    pub(crate) fn holds_background(&self) -> bool {
        self.hold.holds(&self.signals, tokio::time::Instant::now())
    }

    /// Whether the provider's last report says it runs work in the background now, which an ended
    /// provider may have left running.
    pub(crate) fn reports_background(&self) -> bool {
        self.hold
            .reported(&self.signals, tokio::time::Instant::now())
    }

    /// When unconfirmed background work stops keeping the session from resting, while it does.
    pub(crate) fn background_deadline(&self) -> Option<tokio::time::Instant> {
        self.hold.deadline()
    }

    /// The background work's counts for the exit report; none when it was never reported.
    pub(crate) fn background_counts(&self) -> Option<BackgroundCounts> {
        self.signals.exit_counts()
    }

    fn report_status(&mut self) {
        self.status_at = self.sequences.advance().get();
        let message = self.status_message();
        self.watchers.status(message.clone());
        self.broadcast(&message);
    }

    /// Sends `message` to every subscriber, encoded once, and drops those whose connection is
    /// gone.
    pub(crate) fn broadcast(&mut self, message: &HostMessage) {
        let Some(payload) = encoded(message) else {
            return;
        };
        let session = &self.session;
        self.subscribers
            .retain_mut(|subscriber| subscriber.control_payload(session, &payload));
    }

    /// Sends terminal bytes to every subscriber.
    pub(crate) fn terminal(&mut self, channel: u32, sequence: u64, bytes: &Arc<[u8]>) {
        let session = &self.session;
        self.subscribers
            .retain_mut(|subscriber| subscriber.terminal(session, channel, sequence, bytes));
    }

    /// Adds `subscriber` after its replay, ending the catch-up with the current status.
    pub(crate) fn subscribe(&mut self, mut subscriber: Subscriber, replayed: bool) {
        self.detach(subscriber.connection());
        let alive = replayed && subscriber.control(&self.session, &self.status_message());
        if alive {
            self.subscribers.push(subscriber);
        }
    }

    /// Whether a client shows the session now as its own conversation or terminal. A room's lane
    /// that follows an agent beside the conversation does not: an open room kept every member's
    /// provider running for as long as it stayed open, idle or not (pli_37e01583).
    pub(crate) fn attended(&self) -> bool {
        self.subscribers.iter().any(Subscriber::attends)
    }

    /// Whether the agent waits for the person, as a question does.
    pub(crate) fn needs_user(&self) -> bool {
        self.status == SessionStatus::NeedsUser
    }

    pub(crate) fn detach(&mut self, connection: u64) {
        self.subscribers
            .retain(|subscriber| subscriber.connection() != connection);
    }

    fn status_message(&self) -> HostMessage {
        let sequence = NonZeroU64::new(self.status_at).unwrap_or(NonZeroU64::MIN);
        messages::status(&self.session, sequence, self.status, &self.signals)
    }
}

/// Serves commands after the session ended, until `ENDED_RETENTION` passes or every handle drops.
pub(crate) async fn linger(commands: &mut mpsc::Receiver<Command>, mut serve: impl FnMut(Command)) {
    let deadline = tokio::time::sleep(ENDED_RETENTION);
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            command = commands.recv() => match command {
                Some(Command::Release) | None => return,
                Some(command) => serve(command),
            },
            () = &mut deadline => return,
        }
    }
}

/// Closes the queue of a session that ends without lingering and answers the deliveries still
/// in it, by `deliveryId`. They were queued while the provider ended and reach no session, so
/// the actor reports them instead of dropping them with the queue.
pub(crate) fn undelivered(commands: &mut mpsc::Receiver<Command>) -> Vec<String> {
    commands.close();
    let mut deliveries = Vec::new();
    while let Ok(command) = commands.try_recv() {
        if let Command::Deliver { delivery_id, .. } = command {
            deliveries.push(delivery_id);
        }
    }
    deliveries
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{Command, Fanout, Run, SessionHandle, undelivered};
    use crate::subscriber::{Output, Subscriber};
    use lervo_session_core::ports::ConversationMode;
    use lervo_session_protocol::Identifier;
    use tokio::sync::{mpsc, watch};

    #[tokio::test]
    async fn answers_the_deliveries_still_queued_when_a_session_ends_without_lingering() {
        let (handle, mut commands, _ended) = SessionHandle::new(ConversationMode::Native, 1);
        let deliver = |delivery: &str| Command::Deliver {
            delivery_id: delivery.to_owned(),
            text: "turn".to_owned(),
        };
        assert!(handle.send(deliver("dlv_1")).await);
        assert!(handle.send(Command::Stop).await);
        assert!(handle.send(deliver("dlv_2")).await);
        assert_eq!(undelivered(&mut commands), ["dlv_1", "dlv_2"]);
        // The queue is closed, so a later delivery is refused instead of lost.
        assert!(!handle.send(deliver("dlv_3")).await);
    }

    #[tokio::test]
    async fn waits_for_the_end_of_the_process_within_a_deadline() {
        let (handle, _commands, ended) = SessionHandle::new(ConversationMode::Cli, 1);
        assert!(!handle.ended_within(Duration::from_millis(20)).await);
        assert!(handle.is_running());
        ended.send_replace(Run::Ended);
        assert!(handle.ended_within(Duration::from_millis(20)).await);
        assert!(!handle.is_running());
    }

    #[tokio::test]
    async fn counts_a_session_occupied_from_its_start_until_it_says_otherwise_and_never_after_it_ended()
     {
        let (handle, _commands, run) = SessionHandle::new(ConversationMode::Native, 1);
        assert!(handle.is_occupied(), "a session that starts");
        let fanout = Fanout::new(
            Identifier::try_from("ses_1").unwrap(),
            run,
            crate::watch::spawn(),
        );
        fanout.occupied(false);
        assert!(!handle.is_occupied());
        assert!(handle.is_running());
        fanout.occupied(true);
        assert!(handle.is_occupied());
        let mut fanout = fanout;
        fanout.change(lervo_session_core::status::SessionEvent::Exited(
            lervo_session_core::status::EndReason::Completed,
        ));
        fanout.occupied(true);
        assert!(!handle.is_occupied(), "an ended session stays ended");
        assert!(!handle.is_running());
    }

    #[tokio::test]
    async fn lets_a_session_rest_that_only_a_rooms_lane_follows() {
        let mut fanout = Fanout::new(
            Identifier::try_from("ses_1").unwrap(),
            watch::channel(Run::Occupied).0,
            crate::watch::spawn(),
        );
        let (sender, _queue) = mpsc::unbounded_channel();
        let output = |connection| Output::new(connection, sender.clone());
        fanout.subscribe(Subscriber::new(output(1)).following(), true);
        assert!(!fanout.attended());
        // The conversation opened on its own keeps it running until it closes.
        fanout.subscribe(Subscriber::new(output(2)), true);
        assert!(fanout.attended());
        fanout.detach(2);
        assert!(!fanout.attended());
    }

    #[tokio::test]
    async fn counts_an_actor_that_exited_as_ended() {
        let (handle, commands, ended) = SessionHandle::new(ConversationMode::Cli, 1);
        drop((commands, ended));
        assert!(handle.ended_within(Duration::from_millis(20)).await);
        assert!(handle.is_gone());
    }
}
