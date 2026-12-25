//! What a command leaves running when it ends while its provider runs on. The end of a command is
//! like the end of the terminal it ran in: what is left is told with SIGHUP, which ends a program
//! that did not choose to outlive it. A command runs in a kernel session that its shell leads, so
//! what it left is what the provider's run started, what no parent ties to the provider any more,
//! and what has no leader in its kernel session, unless something that still runs under the
//! provider started that session, or may have. A program is of the run when its environment names
//! the run, or when it names none and a look saw its kernel session under the provider. A program that chose to outlive the terminal keeps
//! what it started: only the first of a line of programs is told, and the next one once that ended.
//! No program is told by its name; its name is only reported.

use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::commands::{Commands, Whose, child, reaches, starter};
use super::provider::Inputs;
use super::table::{Mark, Process, Table};
use super::{Root, background};

/// How long a program that was told has to end before it is reported as staying.
const PATIENCE: Duration = Duration::from_secs(5);

/// Why a program was taken for what a finished command left.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    /// A look saw its kernel session under this process of the provider's, which ended.
    Command(u32),
    /// No look saw where its kernel session came from, and nothing ran under the provider.
    Alone,
    /// Nobody can read it, and it shares its kernel session with one that counts.
    Shared,
    /// It was told by a program that kept no reason.
    #[default]
    Unrecorded,
}

/// A program by its process number, with the file name the system keeps of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Program {
    pub pid: u32,
    pub name: String,
}

/// What a program that was not told waits for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Waits {
    /// This process, which started it and still runs: a child of the provider, or a program that a
    /// command left and that stays.
    Starter(u32),
    /// Any child of the provider that runs: no look saw which one started it.
    Unseen,
    /// A look that can tell the provider from its children. It would be told if those that nobody
    /// can judge were the provider; this is the one it was seen under, when a look saw one.
    Provider(Option<u32>),
}

impl Waits {
    /// The process a look saw it under, or that started it.
    #[must_use]
    pub fn on(self) -> Option<u32> {
        match self {
            Self::Starter(pid) => Some(pid),
            Self::Unseen => None,
            Self::Provider(seen) => seen,
        }
    }
}

/// What one look found that was not reported before.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Left {
    /// Programs that ended after they were told, each with why it was.
    pub ended: Vec<(Program, Why)>,
    /// Programs that run on although they were told.
    pub outlived: Vec<Program>,
    /// Daemons: programs in a kernel session that something else leads. They were not told.
    pub daemons: Vec<Program>,
    /// Programs that something which still runs started, or may have, each with what it waits for.
    /// They are told once that is over.
    pub held: Vec<(Program, Waits)>,
}

/// A program that was told that its command ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Told {
    pub(super) started: String,
    pub(super) at: Instant,
    pub(super) name: String,
    pub(super) why: Why,
}

/// What `leftovers` found in one table.
#[derive(Default)]
struct Found {
    left: BTreeMap<u32, Why>,
    /// What else was left, each with the untied program that started it and still runs.
    started: BTreeMap<u32, u32>,
    daemons: BTreeSet<u32>,
    held: BTreeMap<u32, Waits>,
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

/// What a program of the kernel session `session` waits for, which cannot be told yet: `child`, or
/// any child when no look saw one. When it would be told if each that `may_be` the provider were
/// it, only not knowing the provider holds it.
fn waits(
    table: &Table,
    may_be: &BTreeSet<u32>,
    commands: &Commands,
    session: Option<u32>,
    child: Option<u32>,
) -> Waits {
    match commands.whose(table, may_be, session) {
        Whose::Finished(_) | Whose::Alone => Waits::Provider(child),
        Whose::Running(_) | Whose::Unknown => child.map_or(Waits::Unseen, Waits::Starter),
    }
}

/// What finished commands of `root` left, the daemons they started, and what something that still
/// runs under it may have started. One that names no run, because it was started without the
/// conversation's variables or because nobody can read it, is theirs when a look noted its kernel
/// session. One nobody can read is theirs too when an earlier look `seen` it, or when it shares its
/// kernel session with one of them, and then it is sorted as that one is. The
/// kernel session of the provider itself says nothing: the session host and the providers of its
/// other sessions share it. `provider` is what the provider is, and `may_be` that with what nobody
/// could tell from it.
fn leftovers(
    table: &Table,
    root: &Root,
    provider: &BTreeSet<u32>,
    may_be: &BTreeSet<u32>,
    seen: &BTreeMap<u32, String>,
    commands: &Commands,
    own: u32,
) -> Found {
    let spared = background(table, &BTreeSet::from([root.pid]));
    let untied: Vec<(u32, &Process)> = table
        .iter()
        .filter(|(pid, process)| {
            let other = **pid != own && !process.ended && !spared.contains(pid);
            other && !reaches(table, root.pid, **pid)
        })
        .map(|(pid, process)| (*pid, process))
        .collect();
    let mut found = Found::default();
    let (mut left, mut held) = (BTreeSet::new(), BTreeMap::new());
    for (pid, process) in &untied {
        let unread = process.mark == Mark::Unreadable;
        let known = unread && seen.get(pid) == Some(&process.started);
        let ours = match &process.run {
            Some(run) => *run == root.run,
            None => known || commands.noted(provider, process.session),
        };
        // One that is just ending shows no kernel session any more: nothing is known of it.
        if process.session.is_none() || !ours {
            continue;
        }
        match led(table, root.pid, process) {
            Led::Ended => match commands.whose(table, provider, process.session) {
                Whose::Finished(command) => {
                    found.left.insert(*pid, Why::Command(command));
                    left.extend(process.session);
                }
                Whose::Alone => {
                    found.left.insert(*pid, Why::Alone);
                    left.extend(process.session);
                }
                whose @ (Whose::Running(_) | Whose::Unknown) => {
                    let child = if let Whose::Running(child) = whose {
                        Some(child)
                    } else {
                        None
                    };
                    let waits = waits(table, may_be, commands, process.session, child);
                    found.held.insert(*pid, waits);
                    held.extend(process.session.map(|id| (id, waits)));
                }
            },
            Led::Command => {}
            Led::Elsewhere => {
                found.daemons.insert(*pid);
            }
        }
    }
    // Without a provider to ask, no kernel session is known to be another one than its own.
    let own_session = table.get(&root.pid).and_then(|provider| provider.session);
    for (pid, process) in untied {
        let of_a_command = own_session.is_some() && process.session != own_session;
        let session = process.session.filter(|_| of_a_command);
        if process.mark != Mark::Unreadable || found.left.contains_key(&pid) {
            continue;
        }
        if session.is_some_and(|id| left.contains(&id)) {
            found.left.insert(pid, Why::Shared);
        } else if let Some(waits) = session.and_then(|id| held.get(&id)) {
            found.held.insert(pid, *waits);
        }
    }
    let untied = found.left.keys().chain(&found.daemons);
    let untied: BTreeSet<u32> = untied.chain(found.held.keys()).copied().collect();
    for pid in untied.iter().filter(|pid| found.left.contains_key(pid)) {
        found
            .started
            .extend(starter(table, &untied, *pid).map(|first| (*pid, first)));
    }
    found.left.retain(|pid, _| !found.started.contains_key(pid));
    found
}

#[cfg(unix)]
impl super::Family {
    /// Notes which child of the running provider `root` each kernel session came from, while
    /// those children run. It reads the environments of what runs under the provider and of
    /// nothing else, which tell what Lervo runs behind the session. It tells and finds nothing,
    /// so what the session's end ends stays the same. A blocking call.
    pub fn during_command(root: &Root, earlier: Option<Self>, inputs: &Inputs) -> Self {
        let mut family = Self::of(root, earlier);
        if let Some(mut table) = super::table::processes() {
            family.find_provider(&table, inputs.for_a_look());
            let under = |pid: &u32| child(&table, &family.provider_is, *pid).is_some();
            let under = table.keys().copied().filter(under).collect();
            super::table::read_environments(&mut table, &under);
            family.note(&table);
        }
        family
    }

    /// Looks at what the running provider `root` started, and tells what its finished commands
    /// left, each once, that they ended. What `earlier` found stays known while it runs, so its
    /// session still ends it. Answers what is new, and whether some of those told still run and were not
    /// reported, so another look is due, or `None` when the processes could not be looked at. A
    /// blocking call.
    pub fn after_command(
        root: &Root,
        earlier: Option<Self>,
        inputs: &Inputs,
    ) -> (Self, Option<(Left, bool)>) {
        let mut family = Self::of(root, earlier);
        let Some(table) = super::table() else {
            // What was known stays known.
            return (family, None);
        };
        family.find_provider(&table, inputs.for_a_look());
        let (left, tell) = family.sort_left(&table, Instant::now(), std::process::id());
        super::signal(&tell, nix::sys::signal::Signal::SIGHUP);
        let again = !family.told.is_empty();
        (family, Some((left, again)))
    }
}

impl super::Family {
    /// Finds which processes in `table` the provider is, and which it may be. `inputs` tells what
    /// the given processes read.
    pub(super) fn find_provider(
        &mut self,
        table: &Table,
        inputs: impl Fn(&[u32]) -> BTreeMap<u32, String>,
    ) {
        let found = self.looked_for.processes(table, self.provider.pid, inputs);
        self.provider_may_be = found.is.union(&found.unsure).copied().collect();
        self.provider_is = found.is;
    }

    /// Notes which child of the provider each kernel session in `table` came from. What nobody
    /// could tell from the provider counts once as its child and once as the provider, so a later
    /// look that can tell finds the note that holds. The environments of what runs under the
    /// provider must have been read: what Lervo runs behind the session is not the provider.
    pub(super) fn note(&mut self, table: &Table) {
        let spared = background(table, &self.provider_is);
        self.provider_may_be.retain(|pid| !spared.contains(pid));
        self.commands.note(table, &self.provider_is);
        if self.provider_may_be != self.provider_is {
            self.commands.note(table, &self.provider_may_be);
        }
    }

    /// Sorts what is left in `table`: what to report, and whom to tell.
    pub(super) fn sort_left(&mut self, table: &Table, now: Instant, own: u32) -> (Left, Vec<u32>) {
        let root = self.provider.clone();
        let runs = |pid: &u32, started: &mut String| {
            let same = |process: &Process| process.started == *started && !process.ended;
            table.get(pid).is_some_and(same)
        };
        self.seen.retain(runs);
        self.members = self.seen.keys().copied().collect();
        self.members.insert(root.pid);
        self.note(table);
        let sorted = leftovers(
            table,
            &root,
            &self.provider_is,
            &self.provider_may_be,
            &self.seen,
            &self.commands,
            own,
        );
        self.look(table);
        self.stays.retain(runs);
        self.held.retain(runs);
        let named = |pid: u32| Program {
            pid,
            name: table[&pid].program.clone(),
        };
        let mut found = Left::default();
        self.told.retain(|pid, told| {
            let still = runs(pid, &mut told.started);
            if !still {
                let name = std::mem::take(&mut told.name);
                found.ended.push((Program { pid: *pid, name }, told.why));
            }
            still
        });
        // The end of the session still knows one that only its kernel session gave away.
        let held = sorted.held.iter().filter(|(_, waits)| waits.on().is_some());
        let held = held.map(|(pid, _)| pid);
        for pid in sorted.left.keys().chain(sorted.started.keys()).chain(held) {
            self.members.insert(*pid);
            self.seen.insert(*pid, table[pid].started.clone());
        }
        let mut tell = Vec::new();
        for (pid, why) in sorted.left {
            let started = &table[&pid].started;
            if !self.told.contains_key(&pid) && !self.stays.contains_key(&pid) {
                let told = Told {
                    started: started.clone(),
                    at: now,
                    name: table[&pid].program.clone(),
                    why,
                };
                self.told.insert(pid, told);
                tell.push(pid);
            }
        }
        for pid in sorted.daemons {
            let started = table[&pid].started.clone();
            if self.stays.insert(pid, started).is_none() {
                found.daemons.push(named(pid));
            }
        }
        self.told.retain(|pid, told| {
            let waits = now.duration_since(told.at) < PATIENCE;
            if !waits {
                found.outlived.push(named(*pid));
                self.stays.insert(*pid, told.started.clone());
            }
            waits
        });
        // Whether a starter that was just told stays is not known yet.
        let started = sorted.started.into_iter();
        let started = started.filter(|(_, first)| !self.told.contains_key(first));
        let started = started.map(|(pid, first)| (pid, Waits::Starter(first)));
        for (pid, waits) in sorted.held.into_iter().chain(started) {
            let started = table[&pid].started.clone();
            if self.held.insert(pid, started).is_none() {
                found.held.push((named(pid), waits));
            }
        }
        (found, tell)
    }
}
