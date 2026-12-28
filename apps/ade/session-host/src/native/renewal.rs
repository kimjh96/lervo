//! A session whose provider runs on outdated settings has it started again before the next turn
//! (ADR-1076). The provider reads its settings only as it starts, and a session whose turns follow
//! each other never rests long enough to end. The moment is here, right before a turn is written:
//! one that waited for the turn before it, as most do, meets no other.

use lervo_session_core::ports::StreamDecoder;
use lervo_session_stream::StreamProcess;
use tokio::sync::oneshot;

use super::Native;
use super::finish::Leave;
use super::owner_message::HeldMessage;
use crate::rooms::RoomWork;
use crate::session::{Command, Left};

/// Where the session is with starting its provider again.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Renewing {
    /// Nothing is asked.
    #[default]
    Idle,
    /// The session host prepares the next start, and the turns wait.
    Asked,
    /// The provider ends for it, and the turns go to the next run.
    Leaving,
    /// It could not start again, so the provider that runs takes the turns until one ends.
    Passed,
}

impl Renewing {
    /// The provider does not start again now.
    pub(super) fn passes(&mut self) {
        if *self == Self::Asked {
            *self = Self::Passed;
        }
    }

    /// The next turn may ask again.
    pub(super) fn turn_ended(&mut self) {
        if *self == Self::Passed {
            *self = Self::Idle;
        }
    }

    /// Whether the session host works on it, so the session goes on nowhere else.
    pub(super) fn is_underway(self) -> bool {
        matches!(self, Self::Asked | Self::Leaving)
    }
}

impl<D: StreamDecoder> Native<D> {
    /// Whether the turn about to be written waits until the provider has started again, which
    /// this asks for first when it is due.
    pub(super) fn waits_to_renew(&mut self) -> bool {
        if self.renewal == Renewing::Idle
            && self.decoder.settings_outdated()
            && self.may_start_again()
        {
            self.renewal = Renewing::Asked;
            let session = self.fanout.session().as_str().to_owned();
            // The worker outlives every session; a host shutting down ends this one too.
            let _ = self.room.work.send(RoomWork::Renews(session));
        }
        self.renewal.is_underway()
    }

    /// Whether ending the provider now would cut nothing: no turn, no question for the person, and
    /// no work it reports in the background, also past the time that keeps a session from resting.
    fn may_start_again(&self) -> bool {
        !self.in_turn
            && !self.stopping()
            && !self.fanout.needs_user()
            && !self.fanout.reports_background()
    }

    /// Agrees to end the provider for its next start, unless it has work by now. Answers where to
    /// leave what waits.
    pub(super) fn agree_to_renew(
        &mut self,
        agrees: oneshot::Sender<oneshot::Receiver<Left>>,
        stopped: bool,
    ) -> Option<oneshot::Sender<Left>> {
        if self.renewal != Renewing::Asked {
            return None;
        }
        self.renewal = Renewing::Idle;
        if stopped || !self.may_start_again() {
            return None;
        }
        let (next, left) = oneshot::channel();
        // A session host that waits no longer starts nothing, so the provider runs on.
        agrees.send(left).ok()?;
        self.renewal = Renewing::Leaving;
        Some(next)
    }

    /// Gives the provider that runs on what waited: what the owner wrote first.
    pub(super) async fn give_waiting(&mut self, process: &mut StreamProcess) {
        self.give_held(process).await;
        self.deliver_waiting(process).await;
    }

    /// Keeps a turn that comes while the provider ends for the run that follows; gives it back
    /// when none does.
    pub(super) fn keep_for_next(&mut self, command: Command, leave: &Leave) {
        match (command, leave) {
            (Command::Deliver { delivery_id, text }, Leave::Renews(_)) => {
                self.waiting.push_back((delivery_id, text));
            }
            (command @ Command::Send { .. }, Leave::Renews(_)) => {
                self.held.extend(HeldMessage::of(command));
            }
            (command, _) => self.command(command),
        }
    }

    /// What the session leaves for its next run: what the owner wrote first, as it is given first.
    pub(super) fn leave_for_next(&mut self) -> Left {
        let held = std::mem::take(&mut self.held);
        let waiting = std::mem::take(&mut self.waiting);
        let delivered = waiting
            .into_iter()
            .map(|(delivery_id, text)| Command::Deliver { delivery_id, text });
        Left {
            followers: self.fanout.take_followers(),
            turns: held
                .into_iter()
                .map(HeldMessage::into_command)
                .chain(delivered)
                .collect(),
        }
    }
}
