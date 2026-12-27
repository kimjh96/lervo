//! Which child of a provider each kernel session came from, as the looks saw it: a command's shell,
//! which leads one, or another program of the provider's, such as a tool server, which need not.
//! What either started may lead one more. Once the leader is gone, the process table no longer
//! says whose the session was; only an earlier look does.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::background;
use super::table::{Process, Table};

/// Whose a kernel session is that has no leader any more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Whose {
    /// The children it was seen under ended; this is one of them.
    Finished(u32),
    /// No look saw where it came from, and no child of the provider runs.
    Alone,
    /// This child, which still runs.
    Running(u32),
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
    line(table, |at| at == provider, pid).is_some()
}

/// `pid` and its parents up to one that `ends` the line, without it, or `None` when they reach none.
fn line(table: &Table, ends: impl Fn(u32) -> bool, pid: u32) -> Option<Vec<u32>> {
    let (mut at, mut line) = (pid, Vec::new());
    // No line of parents is longer than the table, even when it was read while they changed.
    for _ in 0..=table.len() {
        if ends(at) {
            return Some(line);
        }
        line.push(at);
        at = table.get(&at)?.parent;
    }
    None
}

/// The child of `provider` that `pid` came from: a command's shell, or another program of the
/// provider's, such as a tool server.
pub(super) fn child(table: &Table, provider: &BTreeSet<u32>, pid: u32) -> Option<u32> {
    line(table, |at| provider.contains(&at), pid)?.pop()
}

/// The first of the programs `ours` in the line of parents of `pid` when another than `pid` is it:
/// the one that started it, by itself or through others that all still run.
pub(super) fn starter(table: &Table, ours: &BTreeSet<u32>, pid: u32) -> Option<u32> {
    let first = line(table, |at| !ours.contains(&at), pid)?.pop()?;
    (first != pid).then_some(first)
}

impl Commands {
    /// Notes the child each kernel session in `table` came from, and forgets the sessions that are
    /// over. The provider's own says nothing: the session host and its other providers share it.
    /// Nor does what Lervo runs behind the session: what that leaves is no command's. A kernel
    /// session that turns out to be led by one of those loses its note, which an earlier look
    /// made before the mark was there to see. The environments of what runs under the provider
    /// must have been read.
    pub(super) fn note(&mut self, table: &Table, provider: &BTreeSet<u32>) {
        let running = || table.iter().filter(|(_, process)| !process.ended);
        let sessions: BTreeSet<u32> = running()
            .filter_map(|(_, process)| process.session)
            .collect();
        let spared = background(table, provider);
        self.of
            .retain(|session, _| sessions.contains(session) && !spared.contains(session));
        let own: BTreeSet<u32> = provider
            .iter()
            .filter_map(|pid| table.get(pid)?.session)
            .collect();
        for (pid, process) in running() {
            if let Some(session) = process.session
                && !own.contains(&session)
                && !spared.contains(pid)
                && let Some(child) = child(table, provider, *pid)
            {
                let started = table[&child].started.clone();
                self.of.entry(session).or_default().insert(child, started);
            }
        }
    }

    /// The children of `provider` that the kernel session `session` was seen under. A look that
    /// could not tell a wrapper from the provider may have noted the provider itself.
    fn seen<'a>(
        &'a self,
        provider: &'a BTreeSet<u32>,
        session: Option<u32>,
    ) -> impl Iterator<Item = (&'a u32, &'a String)> {
        let of = session.and_then(|session| self.of.get(&session));
        of.into_iter()
            .flatten()
            .filter(|(pid, _)| !provider.contains(pid))
    }

    /// Every child a kernel session was seen under, each with its start time.
    pub(super) fn children_mut(&mut self) -> impl Iterator<Item = (&u32, &mut String)> {
        self.of.values_mut().flatten()
    }

    /// Whether a look saw the kernel session `session` under a child of `provider`.
    pub(super) fn noted(&self, provider: &BTreeSet<u32>, session: Option<u32>) -> bool {
        self.seen(provider, session).next().is_some()
    }

    /// Whose the kernel session `session` is, once its leader is gone.
    pub(super) fn whose(
        &self,
        table: &Table,
        provider: &BTreeSet<u32>,
        session: Option<u32>,
    ) -> Whose {
        let runs = |process: &Process| !process.ended;
        let seen: Vec<(&u32, &String)> = self.seen(provider, session).collect();
        let Some((first, _)) = seen.first() else {
            let child = |(pid, process): (&u32, &Process)| {
                provider.contains(&process.parent) && !provider.contains(pid) && runs(process)
            };
            return if table.iter().any(child) {
                Whose::Unknown
            } else {
                Whose::Alone
            };
        };
        let same = |(pid, started): &&(&u32, &String)| {
            table
                .get(pid)
                .is_some_and(|process| runs(process) && process.started == **started)
        };
        match seen.iter().find(same) {
            Some((child, _)) => Whose::Running(**child),
            None => Whose::Finished(**first),
        }
    }
}
