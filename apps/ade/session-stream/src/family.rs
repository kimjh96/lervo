//! Ending a provider together with what it started and nothing else: at once when it does not
//! stop, or asked first with SIGTERM when its session ends. A process counts as started by it when
//! its parent does, or when it is in a process group that the provider or one of those leads: the
//! provider leads a group of its own from its start. So does one whose environment names the
//! provider's run, unless it made itself a daemon that no look saw under the provider. A process nobody can tell about is not ended,
//! and neither is one that Lervo runs behind a session.

mod carried;
mod commands;
mod leftovers;
#[cfg(unix)]
mod memory;
mod provider;
mod table;
#[cfg(any(target_os = "macos", all(unix, test)))]
mod told;

use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

pub use carried::CarriedFamily;
use commands::Commands;
pub use leftovers::{Left, Program, Waits, Why};
use leftovers::{Told, is_daemon};
#[cfg(unix)]
pub use memory::{Judgement, Large, MemoryLook, MemoryWatch, Outgrown, physical_memory};
pub use provider::Inputs;
use provider::Provider;
pub(crate) use table::RUN;
use table::{Mark, Process, Table, table};

/// How often the processes are looked at again until none is left.
const ROUNDS: usize = 10;
const BETWEEN_ROUNDS: Duration = Duration::from_millis(100);
/// How often they are looked at while those asked to end may still do so by themselves.
const WHILE_ASKED: Duration = Duration::from_millis(250);

/// A provider: its process, and its run, which the environment of what it starts names.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Root {
    pub pid: u32,
    pub run: String,
}

/// What became of a provider that was ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ended {
    /// Whether the provider itself is gone.
    pub provider: bool,
    /// Whether processes it started were ended with it.
    pub work: bool,
    /// Whether some of what it started still runs, or may.
    pub left: bool,
}

/// The processes that `known` started, with `known` themselves, and whether some of them were left
/// out: those Lervo runs behind a session, with what they started, and one that only its group ties
/// to them and whose environment nobody can read. An unreadable one with a parent among them is
/// what that parent is. `own` is never among them.
fn family(table: &Table, root: &Root, known: &BTreeSet<u32>, own: u32) -> (BTreeSet<u32>, bool) {
    let spared = background(table, known);
    let named = |pid: u32, process: &Process| {
        process.run.as_ref() == Some(&root.run) && !is_daemon(table, root.pid, pid)
    };
    let mut members = known.clone();
    loop {
        let found = table.iter().find_map(|(pid, process)| {
            let child = members.contains(&process.parent);
            let unsure = process.mark == Mark::Unreadable && !child;
            let tied = child || members.contains(&process.group) || named(*pid, process);
            let theirs = tied && !unsure;
            let new = *pid != own && !members.contains(pid) && !spared.contains(pid);
            (theirs && new).then_some(*pid)
        });
        match found {
            Some(pid) => members.insert(pid),
            None => break,
        };
    }
    let left = table.iter().any(|(pid, process)| {
        let tied = members.contains(&process.parent)
            || members.contains(&process.group)
            || process.run.as_ref() == Some(&root.run);
        tied && *pid != own && !members.contains(pid) && !process.ended
    });
    (members, left)
}

/// What Lervo runs behind a session, with what that started, and none of `known`.
fn background(table: &Table, known: &BTreeSet<u32>) -> BTreeSet<u32> {
    let mut spared: BTreeSet<u32> = table
        .iter()
        .filter(|(pid, process)| process.mark == Mark::Background && !known.contains(pid))
        .map(|(pid, _)| *pid)
        .collect();
    while let Some(child) = table.iter().find_map(|(pid, process)| {
        let started = spared.contains(&process.parent) && !known.contains(pid);
        (started && !spared.contains(pid)).then_some(*pid)
    }) {
        spared.insert(child);
    }
    spared
}

/// A provider and what it started, each known by its number and its start time, so a later
/// process of the same number is never taken for one of them. The provider must not have been
/// waited for: until then its number, and the number of the group it leads, stay its own.
pub struct Family {
    provider: Root,
    /// Each member as it was when it was found.
    seen: BTreeMap<u32, String>,
    members: BTreeSet<u32>,
    /// Whether processes it started ran when it was first looked at.
    work: bool,
    /// Whether something tied to it was left out: Lervo's own, or one nobody can trace to it.
    left: bool,
    /// Without the process table only the provider itself is known.
    blind: bool,
    /// The table it was found in, which the first look of its end reuses.
    first: Option<Table>,
    /// What finished commands left, and was told that its command ended.
    told: BTreeMap<u32, Told>,
    /// What stays after its command, and was reported.
    stays: BTreeMap<u32, String>,
    /// What a child that still runs started, or may have, and was reported.
    held: BTreeMap<u32, String>,
    /// Which child of the provider each kernel session came from.
    commands: Commands,
    /// The processes the provider is, as the last look found them: `provider` first.
    provider_is: BTreeSet<u32>,
    /// Those with each child that may be the provider as well, because nobody told what it reads.
    provider_may_be: BTreeSet<u32>,
    looked_for: Provider,
}

impl Family {
    /// The provider alone, before any look.
    fn unseen(root: &Root) -> Self {
        Self {
            provider: root.clone(),
            seen: BTreeMap::new(),
            members: BTreeSet::new(),
            work: false,
            left: false,
            blind: false,
            first: None,
            told: BTreeMap::new(),
            stays: BTreeMap::new(),
            held: BTreeMap::new(),
            commands: Commands::default(),
            provider_is: BTreeSet::from([root.pid]),
            provider_may_be: BTreeSet::from([root.pid]),
            looked_for: Provider::default(),
        }
    }
}

#[cfg(unix)]
impl Family {
    /// The provider with what `earlier` found of it, before a look.
    fn of(root: &Root, earlier: Option<Self>) -> Self {
        let mut family = earlier
            .filter(|earlier| earlier.provider == *root && !earlier.blind)
            .unwrap_or_else(|| Self::unseen(root));
        family.members.insert(root.pid);
        (family.work, family.left, family.first) = (false, false, None);
        family
    }

    /// Finds the provider `root` with what it started now. A blocking call.
    pub fn find(root: &Root) -> Self {
        Self::find_after(root, None)
    }

    /// Finds the provider `root` with what it started now, and with what `earlier` found of it that
    /// still runs. A process that leads a group of its own loses its tie to the provider when the
    /// provider ends, as its parent becomes the system's first process, so only an earlier look
    /// still knows it. A blocking call.
    pub fn find_after(root: &Root, earlier: Option<Self>) -> Self {
        let pid = root.pid;
        let mut family = Self::of(root, earlier);
        let Some(first) = table() else {
            family.blind = true;
            return family;
        };
        family.look(&first);
        family.work = family.members.iter().any(|member| {
            *member != pid && first.get(member).is_some_and(|process| !process.ended)
        });
        family.first = Some(first);
        family
    }

    /// Finds the provider `root` with what it started, and with what `earlier` found of it
    /// (`find_after`), and asks each of them that runs to end with SIGTERM, so each can run its own
    /// shutdown, such as a provider's session-end hook. A blocking call.
    pub fn ask(root: &Root, earlier: Option<Self>) -> Self {
        let mut family = Self::find_after(root, earlier);
        // The table is old by the time the family ends, so its end looks again.
        let asked = match family.first.take() {
            Some(table) => alive(&table, &family.seen),
            None => vec![root.pid],
        };
        signal(&asked, nix::sys::signal::Signal::SIGTERM);
        family
    }

    /// Waits until each member ended, or `until`, and then ends with SIGKILL what still runs. What
    /// was found meanwhile, such as a hook the provider started as it was asked to end, is only
    /// killed then. A blocking call.
    pub fn end(mut self, until: Instant) -> Ended {
        use nix::sys::signal::Signal;

        if self.blind {
            signal(&[self.provider.pid], Signal::SIGKILL);
            return self.ended(true, true);
        }
        let mut rounds = 0;
        loop {
            let Some(table) = self.first.take().or_else(table) else {
                signal(&[self.provider.pid], Signal::SIGKILL);
                return self.ended(true, true);
            };
            self.look(&table);
            let alive = alive(&table, &self.seen);
            if alive.is_empty() {
                return self.ended(true, false);
            }
            let now = Instant::now();
            if now < until {
                std::thread::sleep(WHILE_ASKED.min(until - now));
                continue;
            }
            if rounds == ROUNDS {
                return self.ended(!alive.contains(&self.provider.pid), true);
            }
            rounds += 1;
            signal(&alive, Signal::SIGKILL);
            std::thread::sleep(BETWEEN_ROUNDS);
        }
    }

    /// Adds what the members started since, and drops a member whose number another process took.
    fn look(&mut self, table: &Table) {
        // The one that was seen is gone, so a process of its number is looked at as a new one.
        let reused: Vec<u32> = self
            .seen
            .iter()
            .filter(|(pid, started)| {
                let other = |process: &Process| process.started != **started;
                table.get(pid).is_some_and(other)
            })
            .map(|(pid, _)| *pid)
            .collect();
        for pid in reused {
            self.seen.remove(&pid);
            self.members.remove(&pid);
        }
        let (found, more) = family(table, &self.provider, &self.members, std::process::id());
        self.left |= more;
        for member in found {
            let Some(process) = table.get(&member) else {
                continue;
            };
            let started = self
                .seen
                .entry(member)
                .or_insert_with(|| process.started.clone());
            if *started == process.started {
                self.members.insert(member);
            }
        }
    }

    fn ended(&self, provider: bool, left: bool) -> Ended {
        Ended {
            provider,
            work: self.work,
            left: self.left || left,
        }
    }
}

/// Sends `signal` to each of `processes`, never to a group, to the first process, or to this one.
#[cfg(unix)]
fn signal(processes: &[u32], signal: nix::sys::signal::Signal) {
    let own = std::process::id();
    for process in processes {
        if *process <= 1 || *process == own {
            continue;
        }
        if let Ok(process) = i32::try_from(*process) {
            let _ = nix::sys::signal::kill(nix::unistd::Pid::from_raw(process), signal);
        }
    }
}

/// The processes of `seen` that still run, each the one that was seen.
fn alive(table: &Table, seen: &BTreeMap<u32, String>) -> Vec<u32> {
    seen.iter()
        .filter(|(pid, started)| {
            let same = |process: &Process| process.started == **started && !process.ended;
            table.get(pid).is_some_and(same)
        })
        .map(|(pid, _)| *pid)
        .collect()
}

#[cfg(test)]
mod tests;
