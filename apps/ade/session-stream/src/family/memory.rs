//! What one command of a provider takes of the computer's memory, and ending a command that took
//! more than its share. A command is a child of the provider with everything that child started,
//! whatever its programs are called; the provider itself is none.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use super::commands::{child, reaches};
use super::leftovers::Program;
use super::provider::{Provider, inputs};
use super::table::{Table, processes_with_resident, table};
use super::{BETWEEN_ROUNDS, ROUNDS, alive, background, signal};

/// A provider whose commands hold less than this part of the limit resident is not measured
/// further. The system compresses what a program does not touch, so resident memory may be a
/// fraction of what the program takes; at an eighth, one is missed only when seven parts of its
/// memory are away.
const NEAR_PART: u64 = 8;
/// The system's program that tells what processes take, compressed memory included.
#[cfg(target_os = "macos")]
const FOOTPRINT: &str = "/usr/bin/footprint";
/// How long that program may take before the resident memory stands in for its answer.
#[cfg(target_os = "macos")]
const MEASURE_DEADLINE: Duration = Duration::from_secs(2);

/// The physical memory of this computer in bytes, or `None` where the system does not say.
#[cfg(target_os = "macos")]
pub fn physical_memory() -> Option<u64> {
    let mut system = sysinfo::System::new();
    system.refresh_memory();
    Some(system.total_memory()).filter(|bytes| *bytes > 0)
}

#[cfg(not(target_os = "macos"))]
pub fn physical_memory() -> Option<u64> {
    None
}

/// Watches what the commands of providers take against `limit` bytes for each command.
pub struct MemoryWatch {
    limit: u64,
    /// Which processes each provider is, by its first process.
    providers: BTreeMap<u32, Provider>,
}

/// What one look saw.
pub struct MemoryLook {
    /// Whether some provider's commands hold enough to be looked at again soon.
    pub near: bool,
    pub outgrown: Vec<Outgrown>,
}

/// A command that takes more memory than its limit.
pub struct Outgrown {
    /// The first process of the provider it runs under.
    pub provider: u32,
    /// The program of the command that holds the most.
    pub largest: Program,
    pub bytes: u64,
    /// Each of its processes with its start time, so a later one of the same number is no member.
    seen: BTreeMap<u32, String>,
}

impl MemoryWatch {
    pub fn new(limit: u64) -> Self {
        Self {
            limit,
            providers: BTreeMap::new(),
        }
    }

    /// Looks at the commands of `providers`, each given by its first process. `None` when the
    /// process table could not be read. A blocking call.
    pub fn look(&mut self, providers: &[u32]) -> Option<MemoryLook> {
        self.providers.retain(|first, _| providers.contains(first));
        let (now, resident) = processes_with_resident()?;
        let near: Vec<u32> = providers
            .iter()
            .copied()
            .filter(|first| under(&now, &resident, *first) >= self.limit / NEAR_PART)
            .collect();
        let mut look = MemoryLook {
            near: !near.is_empty(),
            outgrown: Vec::new(),
        };
        for first in near {
            let is = self.providers.entry(first).or_default();
            let is = is.processes(&now, first, inputs);
            for members in commands(&now, &is).into_values() {
                if sum(&members, &resident) < self.limit / NEAR_PART
                    || taken(&members, &resident) <= self.limit
                {
                    continue;
                }
                // Only now are the environments worth reading, which tell Lervo's own programs.
                let members = without_background(members);
                let bytes = taken(&members, &resident);
                if bytes > self.limit
                    && let Some(outgrown) = Outgrown::of(&now, &resident, first, &members, bytes)
                {
                    look.outgrown.push(outgrown);
                }
            }
        }
        Some(look)
    }
}

impl Outgrown {
    fn of(
        table: &Table,
        resident: &BTreeMap<u32, u64>,
        provider: u32,
        members: &BTreeSet<u32>,
        bytes: u64,
    ) -> Option<Self> {
        let largest = members.iter().max_by_key(|pid| resident.get(pid))?;
        let seen = members
            .iter()
            .filter_map(|pid| Some((*pid, table.get(pid)?.started.clone())));
        Some(Self {
            provider,
            largest: Program {
                pid: *largest,
                name: table.get(largest)?.program.clone(),
            },
            bytes,
            seen: seen.collect(),
        })
    }

    /// Asks the command to end with SIGTERM, and after `grace` ends with SIGKILL what still runs,
    /// with what it started meanwhile. Returns whether all of it ended. A blocking call.
    pub fn end(mut self, grace: Duration) -> bool {
        use nix::sys::signal::Signal;

        let asked: Vec<u32> = self.seen.keys().copied().collect();
        // Between the look and now a member may have ended, but not have been numbered anew: the
        // system goes through all its numbers before it uses one again.
        signal(&asked, Signal::SIGTERM);
        std::thread::sleep(grace);
        for _ in 0..ROUNDS {
            let Some(now) = table() else {
                return false;
            };
            self.join(&now);
            let alive = alive(&now, &self.seen);
            if alive.is_empty() {
                return true;
            }
            signal(&alive, Signal::SIGKILL);
            std::thread::sleep(BETWEEN_ROUNDS);
        }
        table().is_some_and(|now| alive(&now, &self.seen).is_empty())
    }

    /// Adds what the members started since, by their parents or by the kernel session one led.
    fn join(&mut self, now: &Table) {
        let spared = background(now, &BTreeSet::new());
        let own = std::process::id();
        while let Some((pid, started)) = now.iter().find_map(|(pid, process)| {
            let session = process.session;
            let tied = self.seen.contains_key(&process.parent)
                || session.is_some_and(|leader| self.seen.contains_key(&leader));
            let new = !self.seen.contains_key(pid) && !spared.contains(pid) && *pid != own;
            (tied && new).then(|| (*pid, process.started.clone()))
        }) {
            self.seen.insert(pid, started);
        }
    }
}

/// The resident memory of everything under `provider` in `table`, without the provider's first
/// process.
fn under(table: &Table, resident: &BTreeMap<u32, u64>, provider: u32) -> u64 {
    let within = |pid: u32| reaches(table, provider, pid);
    let members = table.iter().filter(|(pid, process)| {
        **pid != provider && (within(**pid) || process.session.is_some_and(within))
    });
    members.filter_map(|(pid, _)| resident.get(pid)).sum()
}

/// The processes of each command of `provider`, by the provider's child it is. A process that
/// left its line of parents still belongs to the command whose kernel session it is in.
fn commands(table: &Table, provider: &BTreeSet<u32>) -> BTreeMap<u32, BTreeSet<u32>> {
    let mut commands: BTreeMap<u32, BTreeSet<u32>> = BTreeMap::new();
    for (pid, process) in table {
        if provider.contains(pid) || process.ended {
            continue;
        }
        let of = child(table, provider, *pid).or_else(|| child(table, provider, process.session?));
        if let Some(of) = of {
            commands.entry(of).or_default().insert(*pid);
        }
    }
    commands
}

/// `members` without what Lervo runs behind a session. Without a table nobody can tell, so none
/// is left to end.
fn without_background(mut members: BTreeSet<u32>) -> BTreeSet<u32> {
    let Some(now) = table() else {
        return BTreeSet::new();
    };
    let spared = background(&now, &BTreeSet::new());
    members.retain(|pid| !spared.contains(pid));
    members
}

fn sum(members: &BTreeSet<u32>, resident: &BTreeMap<u32, u64>) -> u64 {
    members.iter().filter_map(|pid| resident.get(pid)).sum()
}

/// What `members` take together: what the system accounts to them, compressed memory included and
/// shared memory once, or their resident memory where it does not say.
fn taken(members: &BTreeSet<u32>, resident: &BTreeMap<u32, u64>) -> u64 {
    footprint(members).unwrap_or_else(|| sum(members, resident))
}

/// The system's own measure of `members`. Asking the kernel directly would take unsafe code,
/// which this workspace forbids.
#[cfg(target_os = "macos")]
fn footprint(members: &BTreeSet<u32>) -> Option<u64> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::sync::mpsc;

    if members.is_empty() {
        return None;
    }
    let named = |pid: &u32| ["-p".to_owned(), pid.to_string()];
    let mut measure = Command::new(FOOTPRINT)
        .args(["-f", "bytes", "--noCategories"])
        .args(members.iter().flat_map(named))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let (told, text) = mpsc::channel();
    if let Some(mut output) = measure.stdout.take() {
        std::thread::spawn(move || {
            let mut text = String::new();
            if output.read_to_string(&mut text).is_ok() {
                let _ = told.send(text);
            }
        });
    }
    let text = text.recv_timeout(MEASURE_DEADLINE);
    let _ = measure.kill();
    let _ = measure.wait();
    parse_footprint(&text.ok()?)
}

#[cfg(not(target_os = "macos"))]
fn footprint(_members: &BTreeSet<u32>) -> Option<u64> {
    None
}

/// The bytes `footprint -f bytes --noCategories` tells: its summary of several processes, which
/// counts shared memory once, or the line of the only one.
#[cfg(any(target_os = "macos", test))]
fn parse_footprint(text: &str) -> Option<u64> {
    let told = |name: &str| {
        text.lines().find_map(|line| {
            let (before, bytes) = line.split_once("Footprint: ")?;
            let bytes = bytes.split_whitespace().next()?.parse::<u64>().ok()?;
            before.trim_end().ends_with(name).then_some(bytes)
        })
    };
    told("Summary").or_else(|| told(""))
}

#[cfg(test)]
mod tests;
