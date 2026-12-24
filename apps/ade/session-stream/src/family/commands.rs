//! Which child of a provider each kernel session came from, as the looks saw it: a command's shell,
//! which leads one, or another program of the provider's, such as a tool server, which need not.
//! What either started may lead one more. Once the leader is gone, the process table no longer
//! says whose the session was; only an earlier look does.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::table::{Process, Table};

/// Whose a kernel session is that has no leader any more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Whose {
    /// The children it was seen under ended; this is one of them.
    Finished(u32),
    /// No look saw where it came from, and no child of the provider runs.
    Alone,
    /// A child that still runs.
    Running,
    /// No look saw where it came from, and a child runs that it may be of.
    Unknown,
}

/// The provider's children each kernel session was seen under, each known by its number and its
/// start time.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub(super) struct Commands {
    of: BTreeMap<u32, BTreeMap<u32, String>>,
}

/// Whether the parents of `pid` reach `provider`.
pub(super) fn reaches(table: &Table, provider: u32, pid: u32) -> bool {
    line(table, provider, pid).is_some()
}

/// `pid` and its parents up to `provider`, without it, or `None` when they do not reach it.
fn line(table: &Table, provider: u32, pid: u32) -> Option<Vec<u32>> {
    let (mut at, mut line) = (pid, Vec::new());
    // No line of parents is longer than the table, even when it was read while they changed.
    for _ in 0..=table.len() {
        if at == provider {
            return Some(line);
        }
        line.push(at);
        at = table.get(&at)?.parent;
    }
    None
}

/// The child of `provider` that `pid` came from: a command's shell, or another program of the
/// provider's, such as a tool server.
fn child(table: &Table, provider: u32, pid: u32) -> Option<u32> {
    line(table, provider, pid)?.pop()
}

impl Commands {
    /// Notes the child each kernel session in `table` came from, and forgets the sessions that are
    /// over. The provider's own says nothing: the session host and its other providers share it.
    pub(super) fn note(&mut self, table: &Table, provider: u32) {
        let running = || table.iter().filter(|(_, process)| !process.ended);
        let sessions: BTreeSet<u32> = running()
            .filter_map(|(_, process)| process.session)
            .collect();
        self.of.retain(|session, _| sessions.contains(session));
        let own = table.get(&provider).and_then(|process| process.session);
        for (pid, process) in running() {
            if let Some(session) = process.session
                && process.session != own
                && let Some(child) = child(table, provider, *pid)
            {
                let started = table[&child].started.clone();
                self.of.entry(session).or_default().insert(child, started);
            }
        }
    }

    /// Whose the kernel session `session` is, once its leader is gone.
    pub(super) fn whose(&self, table: &Table, provider: u32, session: Option<u32>) -> Whose {
        let runs = |process: &Process| !process.ended;
        let Some(seen) = session.and_then(|session| self.of.get(&session)) else {
            let mut children = table.values().filter(|process| process.parent == provider);
            return if children.any(runs) {
                Whose::Unknown
            } else {
                Whose::Alone
            };
        };
        let same = |(pid, started): (&u32, &String)| {
            table
                .get(pid)
                .is_some_and(|process| runs(process) && process.started == *started)
        };
        if seen.iter().any(same) {
            return Whose::Running;
        }
        seen.keys()
            .next()
            .map_or(Whose::Alone, |child| Whose::Finished(*child))
    }
}
