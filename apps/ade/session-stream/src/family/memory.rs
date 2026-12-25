//! What one command of a provider takes of the computer's memory, and ending a command that took
//! more than its share. A look only finds the commands that are large enough to be measured; each
//! is measured by itself, because the system may take seconds to answer for one. A command is a child of the provider with everything that child started,
//! whatever its programs are called; the provider itself is none. What nobody can tell, whose
//! process it is or what it holds, ends nothing.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use super::commands::{child, reaches};
use super::leftovers::Program;
use super::provider::{Provider, inputs};
use super::table::{Table, processes, processes_with_resident, table};
use super::{BETWEEN_ROUNDS, ROUNDS, alive, background, signal};

/// A provider whose commands hold less than this part of the limit resident is not measured
/// further. The system compresses what a program does not touch, so resident memory may be a
/// fraction of what the program takes; at an eighth, one is missed only when seven parts of its
/// memory are away.
const NEAR_PART: u64 = 8;
/// The system's program that tells what processes take, compressed memory included.
#[cfg(target_os = "macos")]
const FOOTPRINT: &str = "/usr/bin/footprint";
/// How long that program may take. What it did not tell by then is unknown. On a busy Mac it took
/// up to 5.04 s (1,772 measures, 2026-12-25), and one that is stopped early starts over at the next
/// look, so a deadline below what it needs would leave a command unjudged for as long as it runs.
#[cfg(any(target_os = "macos", test))]
const MEASURE_DEADLINE: Duration = Duration::from_secs(10);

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
    /// What processes read as their input.
    inputs: fn(&[u32]) -> BTreeMap<u32, String>,
    /// What processes take together, where the system tells.
    measure: fn(&BTreeSet<u32>) -> Option<u64>,
    /// The processes that run, with what their environments tell of them.
    table: fn() -> Option<Table>,
}

/// What one look saw.
pub struct MemoryLook {
    /// Whether some provider's commands hold enough to be looked at again soon.
    pub near: bool,
    /// The commands that hold as much, each to be judged.
    pub large: Vec<Large>,
    /// Whether nobody could tell of a child that holds as much if it is a command, or the provider
    /// behind a wrapper. Such a child is left to run.
    pub unsure: bool,
}

/// A command that holds enough resident memory to be measured.
pub struct Large {
    /// The first process of the provider it runs under.
    pub provider: u32,
    /// Its first process, the provider's child.
    pub command: u32,
    members: BTreeMap<u32, Member>,
    limit: u64,
    measure: fn(&BTreeSet<u32>) -> Option<u64>,
    /// The processes that run, with what their environments tell of them.
    table: fn() -> Option<Table>,
}

/// One process of a command, as the look saw it.
struct Member {
    started: String,
    program: String,
    resident: u64,
}

/// What a measure said of a command.
pub enum Judgement {
    Within,
    Outgrown(Outgrown),
    /// Nobody could tell what it takes, so it is left to run.
    Unmeasured,
}

/// A command that takes more memory than its limit.
pub struct Outgrown {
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
            inputs,
            measure: footprint,
            table,
        }
    }

    /// Finds the commands of `providers`, each given by its first process, that are large enough to
    /// be judged. `None` when the process table could not be read. A blocking call that measures
    /// nothing.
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
            large: Vec::new(),
            unsure: false,
        };
        for first in near {
            let provider = self.providers.entry(first).or_default();
            let provider = provider.processes(&now, first, self.inputs);
            for (command, members) in commands(&now, &provider.is) {
                let held: u64 = members.iter().filter_map(|pid| resident.get(pid)).sum();
                if held < self.limit / NEAR_PART {
                    continue;
                }
                if provider.unsure.contains(&command) {
                    look.unsure = true;
                    continue;
                }
                look.large.push(Large {
                    provider: first,
                    command,
                    members: seen(&now, &resident, &members),
                    limit: self.limit,
                    measure: self.measure,
                    table: self.table,
                });
            }
        }
        Some(look)
    }
}

impl Large {
    /// Measures the command, and says whether it takes more than its limit. A blocking call that
    /// lasts as long as the system takes to answer, which is asked again only when some of what it
    /// measured was not the command's own.
    pub fn judge(mut self) -> Judgement {
        let judged = self.measured();
        if !matches!(judged, Judgement::Outgrown(_)) {
            return judged;
        }
        // Only now are the environments worth reading, which tell Lervo's own programs.
        // While nobody can read them, what the command itself takes is unknown.
        let Some(now) = (self.table)() else {
            return Judgement::Unmeasured;
        };
        let ours = without_background(self.members.keys().copied().collect(), &now);
        if ours.len() == self.members.len() {
            return judged;
        }
        self.members.retain(|pid, _| ours.contains(pid));
        self.measured()
    }

    /// What one measure of the members says.
    fn measured(&self) -> Judgement {
        match self.taken() {
            None => Judgement::Unmeasured,
            Some(bytes) if bytes <= self.limit => Judgement::Within,
            Some(bytes) => self
                .outgrown(bytes)
                .map_or(Judgement::Within, Judgement::Outgrown),
        }
    }

    /// What the members take together as the system accounts it, compressed memory included, or
    /// `None` when nobody could tell. Memory they share counts once, but in full for each fork that
    /// wrote into it. Their resident memory is no answer in its place: it counts shared memory once
    /// for each process.
    fn taken(&self) -> Option<u64> {
        if self.members.is_empty() {
            return Some(0);
        }
        (self.measure)(&self.members.keys().copied().collect()).or_else(|| {
            // Nothing is told of a command that ended meanwhile, and it takes nothing.
            let ended = processes().is_some_and(|now| alive(&now, &self.started()).is_empty());
            ended.then_some(0)
        })
    }

    fn started(&self) -> BTreeMap<u32, String> {
        let started = self.members.iter();
        started
            .map(|(pid, member)| (*pid, member.started.clone()))
            .collect()
    }

    /// The command as one that takes `bytes`, or `None` when it has no member left to end.
    fn outgrown(&self, bytes: u64) -> Option<Outgrown> {
        let (pid, largest) = self
            .members
            .iter()
            .max_by_key(|(_, member)| member.resident)?;
        Some(Outgrown {
            largest: Program {
                pid: *pid,
                name: largest.program.clone(),
            },
            bytes,
            seen: self.started(),
        })
    }
}

impl Outgrown {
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

/// Each of `members` as `table` shows it.
fn seen(
    table: &Table,
    resident: &BTreeMap<u32, u64>,
    members: &BTreeSet<u32>,
) -> BTreeMap<u32, Member> {
    let member = |pid: &u32| {
        let process = table.get(pid)?;
        let member = Member {
            started: process.started.clone(),
            program: process.program.clone(),
            resident: resident.get(pid).copied().unwrap_or(0),
        };
        Some((*pid, member))
    };
    members.iter().filter_map(member).collect()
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

/// `members` without what Lervo runs behind a session in `now`.
fn without_background(mut members: BTreeSet<u32>, now: &Table) -> BTreeSet<u32> {
    let spared = background(now, &BTreeSet::new());
    members.retain(|pid| !spared.contains(pid));
    members
}

/// The system's own measure of `members`. Asking the kernel directly would take unsafe code,
/// which this workspace forbids.
#[cfg(target_os = "macos")]
fn footprint(members: &BTreeSet<u32>) -> Option<u64> {
    let named = |pid: &u32| ["-p".to_owned(), pid.to_string()];
    let mut measure = std::process::Command::new(FOOTPRINT);
    measure
        .args(["-f", "bytes", "--noCategories"])
        .args(members.iter().flat_map(named));
    parse_footprint(&told_within(&mut measure, MEASURE_DEADLINE)?)
}

/// What `program` writes until it ends, or `None` when it takes longer than `deadline`. It is
/// stopped then.
#[cfg(any(target_os = "macos", test))]
fn told_within(program: &mut std::process::Command, deadline: Duration) -> Option<String> {
    use std::io::Read;
    use std::process::Stdio;
    use std::sync::mpsc;

    let mut running = program
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let (told, text) = mpsc::channel();
    if let Some(mut output) = running.stdout.take() {
        std::thread::spawn(move || {
            let mut text = String::new();
            if output.read_to_string(&mut text).is_ok() {
                let _ = told.send(text);
            }
        });
    }
    let text = text.recv_timeout(deadline);
    let _ = running.kill();
    let _ = running.wait();
    text.ok()
}

/// The kernel's own measure of `members`: the share of each in the memory it maps, what is in swap
/// included. One that ended or belongs to another user has none.
#[cfg(target_os = "linux")]
fn footprint(members: &BTreeSet<u32>) -> Option<u64> {
    let shares = members.iter().filter_map(|pid| {
        let text = std::fs::read_to_string(format!("/proc/{pid}/smaps_rollup")).ok()?;
        parse_share(&text)
    });
    shares.reduce(|sum, share| sum + share)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn footprint(_members: &BTreeSet<u32>) -> Option<u64> {
    None
}

/// The bytes a `smaps_rollup` tells as the share of its process.
#[cfg(any(target_os = "linux", test))]
fn parse_share(text: &str) -> Option<u64> {
    let told = |name: &str| {
        let rest = text.lines().find_map(|line| line.strip_prefix(name))?;
        rest.split_whitespace().next()?.parse::<u64>().ok()
    };
    Some((told("Pss:")? + told("SwapPss:").unwrap_or(0)) * 1024)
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
