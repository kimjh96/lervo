//! Ending a session's provider so that it starts again under the same session, because it runs on
//! settings that only a start changes (ADR-1076).

use std::time::Duration;

use lervo_session_protocol::Identifier;
use tokio::sync::oneshot;

use super::{Command, SessionHandle};
use crate::messages;
use crate::rooms::Room;
use crate::subscriber::Subscriber;

/// Who followed a session whose provider starts again.
pub(crate) struct Followers {
    session: Identifier,
    subscribers: Vec<Subscriber>,
}

impl Followers {
    pub(super) fn new(session: Identifier, subscribers: Vec<Subscriber>) -> Self {
        Self {
            session,
            subscribers,
        }
    }

    /// Tells each client to attach again, which finds the session as it is now.
    fn attach_again(self) {
        let again = messages::resync_required(&self.session);
        for mut subscriber in self.subscribers {
            // A client that is gone follows nothing.
            let _ = subscriber.control(&self.session, &again);
        }
    }
}

/// What a session leaves for its next run.
pub(crate) struct Left {
    pub(crate) followers: Followers,
    /// What the owner wrote, which is given first, as the commands that brought it.
    pub(crate) words: Vec<Command>,
    /// The delivered turns that wait, in the same way.
    pub(crate) delivered: Vec<Command>,
}

impl Left {
    /// Adds the turns that came since, in order, behind those that wait.
    pub(crate) fn add(&mut self, turns: Vec<Command>) {
        let (delivered, words): (Vec<_>, Vec<_>) = turns
            .into_iter()
            .partition(|turn| matches!(turn, Command::Deliver(_)));
        self.words.extend(words);
        self.delivered.extend(delivered);
    }

    /// Whether no turn waits.
    pub(crate) fn is_handed_over(&self) -> bool {
        self.words.is_empty() && self.delivered.is_empty()
    }

    /// Gives the next run what waits.
    pub(crate) async fn hand_over(&mut self, next: &SessionHandle) {
        for turn in self.words.drain(..).chain(self.delivered.drain(..)) {
            next.send(turn).await;
        }
    }

    /// Has the followers attach to the next run.
    pub(crate) fn go_on(self) {
        self.followers.attach_again();
    }

    /// No run follows: what waited goes back to who gave it. Attaching then opens the session and
    /// shows why it does not start.
    pub(crate) fn give_back(self, room: &Room) {
        for turn in self.words.into_iter().chain(self.delivered) {
            turn.give_back(self.followers.session.as_str(), room);
        }
        self.followers.attach_again();
    }
}

/// What became of the asking.
pub(crate) enum Renewal {
    /// The session has work by now and runs on.
    Declined,
    /// The provider ended, and this waits for the next.
    Ended(Left),
    /// The provider ended, and the session was stopped meanwhile, so nothing follows.
    Stopped,
    /// The session agreed, and its provider did not end in time.
    Late,
}

impl SessionHandle {
    /// Ends the provider, within `deadline` of agreeing, unless the session has work by now.
    pub(crate) async fn give_way(&self, deadline: Duration) -> Renewal {
        let (agrees, agreed) = oneshot::channel();
        if !self.send(Command::Renew { agrees }).await {
            return Renewal::Declined;
        }
        // One that does not get to the question in time finds nobody waiting, and runs on.
        let Ok(Ok(left)) = tokio::time::timeout(deadline, agreed).await else {
            return Renewal::Declined;
        };
        let ended = async {
            let left = left.await;
            self.ended().await;
            left
        };
        match tokio::time::timeout(deadline, ended).await {
            Ok(Ok(left)) => Renewal::Ended(left),
            Ok(Err(_)) => Renewal::Stopped,
            Err(_) => Renewal::Late,
        }
    }
}
