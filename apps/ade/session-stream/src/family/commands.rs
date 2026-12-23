//! Which command of a provider each kernel session came from, as the looks saw it. A command's
//! shell leads a kernel session, and a program the command started may lead another. Once the
//! leader is gone, the process table no longer says whose the session was; only an earlier look
//! does.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::table::{Process, Table};

/// Whose a kernel session is that has no leader any more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Whose {
    /// Every command it could have come from ended.
    Finished,
    /// A command that still runs.
    Running,
    /// No look saw where it came from, and a command runs that it may belong to.
    Unknown,
}

/// The commands each kernel session was seen under, each known by its number and its start time.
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

/// The command of `provider` that `pid` runs in: of its line, the one nearest to the provider that
/// leads a kernel session.
fn command(table: &Table, provider: u32, pid: u32) -> Option<u32> {
    let leads = |pid: &u32| table.get(pid).and_then(|process| process.session) == Some(*pid);
    line(table, provider, pid)?.into_iter().rev().find(leads)
}

impl Commands {
    /// Notes the command of each kernel session in `table`, and forgets the sessions that are over.
    pub(super) fn note(&mut self, table: &Table, provider: u32) {
        let running = || table.iter().filter(|(_, process)| !process.ended);
        let sessions: BTreeSet<u32> = running()
            .filter_map(|(_, process)| process.session)
            .collect();
        self.of.retain(|session, _| sessions.contains(session));
        for (pid, process) in running() {
            if let Some(session) = process.session
                && let Some(command) = command(table, provider, *pid)
            {
                let started = table[&command].started.clone();
                self.of.entry(session).or_default().insert(command, started);
            }
        }
    }

    /// Whose the kernel session `session` is, once its leader is gone.
    pub(super) fn whose(&self, table: &Table, provider: u32, session: Option<u32>) -> Whose {
        let runs = |process: &Process| !process.ended;
        let Some(seen) = session.and_then(|session| self.of.get(&session)) else {
            let one_runs = table.iter().any(|(pid, process)| {
                runs(process) && command(table, provider, *pid) == Some(*pid)
            });
            return if one_runs {
                Whose::Unknown
            } else {
                Whose::Finished
            };
        };
        let same = |(pid, started): (&u32, &String)| {
            table
                .get(pid)
                .is_some_and(|process| runs(process) && process.started == *started)
        };
        if seen.iter().any(same) {
            Whose::Running
        } else {
            Whose::Finished
        }
    }
}
