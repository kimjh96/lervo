//! What a command leaves running when it ends while its provider runs on. The end of a command is
//! like the end of the terminal it ran in: what is left is told with SIGHUP, which ends a program
//! that did not choose to outlive it. A command runs in a kernel session that its shell leads, so
//! what it left is what the provider's run started, what no parent ties to the provider any more,
//! and what has no leader in its kernel session. No program is told by its name.

use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

use super::table::{Mark, Process, Table};
use super::{Root, background};

/// How long a program that was told has to end before it is reported as staying.
const PATIENCE: Duration = Duration::from_secs(5);

/// What one look found that was not reported before.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Left {
    /// How many programs ended after they were told.
    pub ended: usize,
    /// Programs that run on although they were told.
    pub outlived: Vec<u32>,
    /// Daemons: programs in a kernel session that something else leads. They were not told.
    pub daemons: Vec<u32>,
}

/// Whether the parents of `pid` reach `provider`.
fn reaches(table: &Table, provider: u32, pid: u32) -> bool {
    let mut at = pid;
    // No line of parents is longer than the table, even when it was read while they changed.
    for _ in 0..=table.len() {
        if at == provider {
            return true;
        }
        match table.get(&at) {
            Some(process) => at = process.parent,
            None => return false,
        }
    }
    false
}

/// What the kernel session of a process says about it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Led {
    /// Its leader ended, as the shell of a finished command did.
    Ended,
    /// The provider's command that leads it runs on.
    Command,
    /// Something else leads it, or nobody can tell.
    Elsewhere,
}

fn led(table: &Table, provider: u32, process: &Process) -> Led {
    let Some(leader) = process.session else {
        return Led::Elsewhere;
    };
    match table.get(&leader) {
        Some(shell) if !shell.ended && reaches(table, provider, leader) => Led::Command,
        Some(shell) if !shell.ended => Led::Elsewhere,
        _ => Led::Ended,
    }
}

/// Whether no parent and no command ties `pid` to `provider` while its kernel session is led, as
/// that of a program is that made itself a daemon.
pub(super) fn is_daemon(table: &Table, provider: u32, pid: u32) -> bool {
    let elsewhere = |process| led(table, provider, process) == Led::Elsewhere;
    table.get(&pid).is_none_or(elsewhere) && !reaches(table, provider, pid)
}

/// What finished commands of `root` left, and the daemons they started. One nobody can read is
/// theirs when an earlier look `seen` it, or when it shares its kernel session with one of them.
pub(super) fn leftovers(
    table: &Table,
    root: &Root,
    seen: &BTreeMap<u32, String>,
    own: u32,
) -> (BTreeSet<u32>, BTreeSet<u32>) {
    let spared = background(table, &BTreeSet::from([root.pid]));
    let untied: Vec<(u32, &Process)> = table
        .iter()
        .filter(|(pid, process)| {
            let other = **pid != own && !process.ended && !spared.contains(pid);
            other && !reaches(table, root.pid, **pid)
        })
        .map(|(pid, process)| (*pid, process))
        .collect();
    let (mut left, mut daemons) = (BTreeSet::new(), BTreeSet::new());
    let mut sessions = BTreeSet::new();
    for (pid, process) in &untied {
        let unread = process.mark == Mark::Unreadable;
        let known = unread && seen.get(pid) == Some(&process.started);
        if process.run.as_ref() != Some(&root.run) && !known {
            continue;
        }
        match led(table, root.pid, process) {
            Led::Ended => {
                left.insert(*pid);
                sessions.extend(process.session);
            }
            Led::Command => {}
            Led::Elsewhere => {
                daemons.insert(*pid);
            }
        }
    }
    for (pid, process) in untied {
        let shares = process.session.is_some_and(|id| sessions.contains(&id));
        if shares && process.mark == Mark::Unreadable {
            left.insert(pid);
        }
    }
    (left, daemons)
}

#[cfg(unix)]
impl super::Family {
    /// Looks at what the running provider `root` started, and tells what its finished commands
    /// left, each once, that they ended. What `earlier` found stays known while it runs, except a
    /// daemon. Answers what is new, and whether some of those told still run and were not
    /// reported, so another look is due, or `None` when the processes could not be looked at. A
    /// blocking call.
    pub fn after_command(root: &Root, earlier: Option<Self>) -> (Self, Option<(Left, bool)>) {
        let mut family = Self::of(root, earlier);
        let Some(table) = super::table() else {
            // What was known stays known.
            return (family, None);
        };
        let (left, tell) = family.sort_left(&table, Instant::now(), std::process::id());
        super::signal(&tell, nix::sys::signal::Signal::SIGHUP);
        let again = !family.told.is_empty();
        (family, Some((left, again)))
    }
}

impl super::Family {
    /// Sorts what is left in `table`: what to report, and whom to tell.
    pub(super) fn sort_left(&mut self, table: &Table, now: Instant, own: u32) -> (Left, Vec<u32>) {
        let root = self.provider.clone();
        let runs = |pid: &u32, started: &mut String| {
            let same = |process: &Process| process.started == *started && !process.ended;
            table.get(pid).is_some_and(same)
        };
        self.seen
            .retain(|pid, started| runs(pid, started) && !is_daemon(table, root.pid, *pid));
        self.members = self.seen.keys().copied().collect();
        self.members.insert(root.pid);
        let (left, daemons) = leftovers(table, &root, &self.seen, own);
        self.look(table);
        self.stays.retain(runs);
        let told = self.told.len();
        self.told.retain(|pid, (started, _)| runs(pid, started));
        let mut found = Left {
            ended: told - self.told.len(),
            ..Left::default()
        };
        let mut tell = Vec::new();
        for pid in left {
            let started = &table[&pid].started;
            // The end of the session still knows one that only its kernel session gave away.
            self.members.insert(pid);
            self.seen.insert(pid, started.clone());
            if !self.told.contains_key(&pid) && !self.stays.contains_key(&pid) {
                self.told.insert(pid, (started.clone(), now));
                tell.push(pid);
            }
        }
        for pid in daemons {
            let started = table[&pid].started.clone();
            if self.stays.insert(pid, started).is_none() {
                found.daemons.push(pid);
            }
        }
        self.told.retain(|pid, (started, at)| {
            let waits = now.duration_since(*at) < PATIENCE;
            if !waits {
                found.outlived.push(*pid);
                self.stays.insert(*pid, started.clone());
            }
            waits
        });
        (found, tell)
    }
}
