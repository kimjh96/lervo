//! The registry of session handles: sessions by identifier, the session of each terminal channel,
//! and each workspace's latest session. Only the lifecycle changes it, and it holds the registry's
//! lock only for these quick lookups and inserts, never across I/O.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use lervo_session_core::ports::ConversationMode;
use lervo_session_protocol::Identifier;
use tokio::sync::Notify;

use crate::session::{Command, MAX_RETAINED_ENDED, SessionHandle};

/// What comes for a session while its provider starts again, until the next run was handed all that
/// came before.
pub(crate) struct BetweenRuns {
    session: Identifier,
    /// The run that makes way, which takes what comes for as long as it runs.
    leaving: u32,
    /// The turns that came since, oldest first.
    pub(crate) turns: Vec<Command>,
}

impl BetweenRuns {
    pub(crate) fn new(session: Identifier, leaving: &SessionHandle) -> Self {
        Self {
            session,
            leaving: leaving.channel,
            turns: Vec::new(),
        }
    }
}

#[derive(Default)]
pub(crate) struct Registry {
    pub(crate) sessions: HashMap<Identifier, SessionHandle>,
    pub(crate) channels: HashMap<u32, Identifier>,
    /// The latest session of each workspace.
    pub(crate) workspaces: HashMap<Identifier, Identifier>,
    /// The session whose provider makes way for its next run, until that run has what was kept for
    /// it. The lifecycle starts one provider again at a time.
    pub(crate) renewing: Option<BetweenRuns>,
    /// Told of each session that joins, for whoever waits while none works.
    pub(crate) joined: Arc<Notify>,
}

impl Registry {
    /// Releases the oldest ended sessions beyond `MAX_RETAINED_ENDED`. Channels only grow, so the
    /// lowest channels belong to the oldest sessions.
    pub(crate) fn release_oldest_ended(&self) {
        let mut ended: Vec<&SessionHandle> = self
            .sessions
            .values()
            .filter(|handle| !handle.is_running() && !handle.is_gone())
            .collect();
        if ended.len() <= MAX_RETAINED_ENDED {
            return;
        }
        ended.sort_by_key(|handle| handle.channel);
        for handle in &ended[..ended.len() - MAX_RETAINED_ENDED] {
            handle.release();
        }
    }

    /// Forgets sessions whose actor exited, so the registry stays as large as the live sessions.
    pub(crate) fn prune(&mut self) {
        self.sessions.retain(|_, handle| !handle.is_gone());
        let sessions = &self.sessions;
        self.channels
            .retain(|_, session| sessions.contains_key(session));
        self.workspaces
            .retain(|_, session| sessions.contains_key(session));
    }

    /// The sessions that still exist.
    pub(crate) fn live(&self) -> HashSet<Identifier> {
        self.sessions.keys().cloned().collect()
    }

    /// The workspace's session while its provider process runs.
    pub(crate) fn running(&self, workspace: &Identifier) -> Option<(Identifier, SessionHandle)> {
        let session = self.workspaces.get(workspace)?;
        let handle = self.sessions.get(session)?;
        handle
            .is_running()
            .then(|| (session.clone(), handle.clone()))
    }

    /// The session's handle while its provider runs a native conversation, and whether it makes way
    /// for its next run, seen at one moment.
    pub(crate) fn native(&self, session: &Identifier) -> (Option<SessionHandle>, bool) {
        let handle = self.sessions.get(session).cloned();
        (
            handle.filter(|handle| handle.mode == ConversationMode::Native && handle.is_running()),
            self.renewing
                .as_ref()
                .is_some_and(|between| between.session == *session),
        )
    }

    /// Keeps a turn for the session's next run: while no provider of it runs, and also once that run
    /// is there, until it was handed what was kept before (`kept_for_next`), or the turn would pass
    /// those. Answers the turn when a run can take it, or none will come.
    pub(crate) fn keep_for_next(&mut self, session: &Identifier, turn: Command) -> Option<Command> {
        let (running, _) = self.native(session);
        match &mut self.renewing {
            Some(between)
                if between.session == *session
                    && running.is_none_or(|handle| handle.channel != between.leaving) =>
            {
                between.turns.push(turn);
                None
            }
            _ => Some(turn),
        }
    }

    /// The turns kept for the next run since the last call. Once there are none and the caller has
    /// `handed` over all it had, the run takes what comes from here on: both are seen at one moment,
    /// so no turn is kept that nobody hands over.
    pub(crate) fn kept_for_next(&mut self, handed: bool) -> Vec<Command> {
        let kept = self
            .renewing
            .as_mut()
            .map(|between| std::mem::take(&mut between.turns))
            .unwrap_or_default();
        if handed && kept.is_empty() {
            self.renewing = None;
        }
        kept
    }

    /// A session of an agent that joined its workspace's conversation. It never becomes the
    /// workspace's session, which stays the lead's (Lervo ADE rooms).
    pub(crate) fn insert_member(&mut self, session: Identifier, handle: SessionHandle) {
        self.join(session, handle);
    }

    pub(crate) fn insert(
        &mut self,
        workspace: Identifier,
        session: Identifier,
        handle: SessionHandle,
    ) {
        self.workspaces.insert(workspace, session.clone());
        self.join(session, handle);
    }

    fn join(&mut self, session: Identifier, handle: SessionHandle) {
        self.channels.insert(handle.channel, session.clone());
        self.sessions.insert(session, handle);
        self.joined.notify_one();
    }
}

#[cfg(test)]
mod tests;
