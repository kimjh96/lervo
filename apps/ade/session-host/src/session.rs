//! What every session actor shares: its commands, its handle, and the fan-out of sequenced
//! updates to subscribers. Each actor alone owns its session's state, so no lock guards it (ADE
//! convention, "Encapsulation").

use std::num::NonZeroU64;
use std::sync::Arc;
use std::time::Duration;

use lervo_session_core::sequence::SequenceCounter;
use lervo_session_core::signals::{BackgroundCounts, BackgroundTask, Signals};

use crate::signals::BackgroundHold;
use lervo_session_core::status::{SessionEvent, SessionStatus};
use lervo_session_protocol::{HostMessage, Identifier};
use tokio::sync::{mpsc, watch};

use crate::messages;
use crate::native::{Brake, Stood};
use crate::subscriber::{Subscriber, encoded};
use lervo_session_core::ports::ConversationMode;

/// How long an ended session still answers attaches and ranges before its actor exits. After
/// that, `session.open` starts the session again.
pub(crate) const ENDED_RETENTION: Duration = Duration::from_secs(10 * 60);
/// Ended sessions retained at once; opening a session releases the oldest beyond this.
pub(crate) const MAX_RETAINED_ENDED: usize = 32;
const COMMAND_QUEUE: usize = 64;

mod command;
mod renewal;
mod unheard;

pub(crate) use command::{Command, Delivery, Range, Reply};
pub(crate) use renewal::{Followers, Left, Renewal};
pub(crate) use unheard::Unheard;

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
    /// The provider's first process, when the system numbered it.
    provider: Option<u32>,
    /// The way a stop takes to a native session's provider.
    brake: Option<Brake>,
    /// Where a native session stands before the next program takes over; a terminal has none.
    standing: Option<watch::Receiver<Stood>>,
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
            provider: None,
            brake: None,
            standing: None,
        };
        (handle, receiver, run_sender)
    }

    /// The handle of a session whose provider's first process is `provider`.
    pub(crate) fn with_provider(mut self, provider: Option<u32>) -> Self {
        self.provider = provider;
        self
    }

    /// The provider's first process while the session runs with work (`Run::Occupied`).
    pub(crate) fn working_provider(&self) -> Option<u32> {
        self.provider.filter(|_| self.is_occupied())
    }

    /// Waits until the session runs with work, or until its actor exited.
    pub(crate) async fn occupied(&self) {
        let mut run = self.run.clone();
        let _ = run.wait_for(|run| *run == Run::Occupied).await;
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

    /// The handle of a session that says through `standing` whether another program can take it.
    pub(crate) fn with_standing(mut self, standing: watch::Receiver<Stood>) -> Self {
        self.standing = Some(standing);
        self
    }

    /// Where the session stands before the next program takes over; none for a terminal.
    pub(crate) fn standing(&self) -> Option<watch::Receiver<Stood>> {
        self.standing.clone()
    }

    /// Whether no command waits for the actor.
    pub(crate) fn is_unasked(&self) -> bool {
        self.commands.capacity() == self.commands.max_capacity()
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

    /// The sequence of the session's newest change, or 0 before its first.
    pub(crate) fn sequence(&self) -> u64 {
        self.sequences.last()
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

    /// The background work the provider last reported, and whether that is unconfirmed.
    pub(crate) fn background(&self) -> Option<(Vec<BackgroundTask>, bool)> {
        let (tasks, unconfirmed) = self.signals.shown_background()?;
        Some((tasks.to_vec(), unconfirmed))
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

    /// Gives away who follows the session, who then hear nothing more of it from here.
    pub(crate) fn take_followers(&mut self) -> Followers {
        Followers::new(self.session.clone(), std::mem::take(&mut self.subscribers))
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

/// Closes the queue of a session and answers what is still in it. It was queued while the provider
/// ended and reaches no provider, so the actor answers it instead of dropping it with the queue.
pub(crate) fn unserved(commands: &mut mpsc::Receiver<Command>) -> Vec<Command> {
    commands.close();
    std::iter::from_fn(|| commands.try_recv().ok()).collect()
}

#[cfg(test)]
mod tests;
