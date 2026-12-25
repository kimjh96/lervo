//! Which processes the provider is. The session host starts one, and that one may only run the
//! provider, as a version manager's wrapper does while it stays. A wrapper hands on the input it
//! was given, which the session host writes to; a tool server or a command gets one of its own. So
//! the provider is the first process with those that read the same input, and no name counts.

use std::collections::{BTreeMap, BTreeSet};

use super::table::{Process, Table};

/// The system's program that tells what a process has open.
#[cfg(target_os = "macos")]
const LSOF: &str = "/usr/sbin/lsof";

/// The processes the provider is, as the looks found them.
#[derive(Default)]
pub(super) struct Provider {
    /// Children with an input of their own, each with its start time. A process never gets the
    /// input it was started without, so none is asked twice.
    apart: BTreeMap<u32, String>,
}

/// What one look found of a provider.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Found {
    /// The processes it is.
    pub(super) is: BTreeSet<u32>,
    /// Those that may be the provider as well, because nobody told what they read.
    pub(super) unsure: BTreeSet<u32>,
}

impl Provider {
    /// The provider's processes in `table`: `first`, and each that reads the input of `first` and
    /// that one of them started in its own kernel session. `inputs` tells what the given processes
    /// read.
    pub(super) fn processes(
        &mut self,
        table: &Table,
        first: u32,
        inputs: impl Fn(&[u32]) -> BTreeMap<u32, String>,
    ) -> Found {
        let same = |process: &Process, started: &str| process.started == started && !process.ended;
        self.apart
            .retain(|pid, started| table.get(pid).is_some_and(|process| same(process, started)));
        let own = table.get(&first).and_then(|process| process.session);
        let mut provider = BTreeSet::from([first]);
        let mut unsure = BTreeSet::new();
        loop {
            let mut ask: Vec<u32> = table
                .iter()
                .filter(|(pid, process)| {
                    let child = provider.contains(&process.parent) && !provider.contains(pid);
                    let beside = process.session == own && !process.ended;
                    child && beside && !self.apart.contains_key(pid)
                })
                .map(|(pid, _)| *pid)
                .collect();
            if ask.is_empty() {
                break;
            }
            ask.push(first);
            let read = inputs(&ask);
            let Some(input) = read.get(&first) else {
                unsure.extend(ask.into_iter().filter(|pid| *pid != first));
                break;
            };
            unsure = ask
                .into_iter()
                .filter(|pid| !read.contains_key(pid))
                .collect();
            let known = provider.len();
            for (pid, its) in &read {
                if its == input {
                    provider.insert(*pid);
                } else if let Some(process) = table.get(pid) {
                    self.apart.insert(*pid, process.started.clone());
                }
            }
            if provider.len() == known {
                break;
            }
        }
        Found {
            is: provider,
            unsure,
        }
    }
}

/// What each of `processes` reads as its standard input, for those the system tells of.
#[cfg(target_os = "linux")]
pub(super) fn inputs(processes: &[u32]) -> BTreeMap<u32, String> {
    let input = |pid: &u32| {
        let input = std::fs::read_link(format!("/proc/{pid}/fd/0")).ok()?;
        Some((*pid, input.to_string_lossy().into_owned()))
    };
    processes.iter().filter_map(input).collect()
}

/// What each of `processes` reads as its standard input, for those the system tells of. Reading it
/// from the kernel directly would take unsafe code, which this workspace forbids.
#[cfg(target_os = "macos")]
pub(super) fn inputs(processes: &[u32]) -> BTreeMap<u32, String> {
    use std::process::{Command, Stdio};

    let pids: Vec<String> = processes.iter().map(u32::to_string).collect();
    // `-b` and `-w` keep it from waiting for a file system that does not answer.
    let output = Command::new(LSOF)
        .args(["-b", "-w", "-n", "-P", "-a", "-d", "0", "-F", "ptdn", "-p"])
        .arg(pids.join(","))
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output();
    // It also fails when one of the processes ended, and still tells of the others.
    output.map_or_else(
        |_| BTreeMap::new(),
        |output| parse(&String::from_utf8_lossy(&output.stdout)),
    )
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub(super) fn inputs(_processes: &[u32]) -> BTreeMap<u32, String> {
    BTreeMap::new()
}

/// The fields of `lsof -F ptdn`: a line `p<pid>`, then the type, the device, and the name of its
/// input, a line each.
#[cfg(any(target_os = "macos", test))]
fn parse(text: &str) -> BTreeMap<u32, String> {
    let mut inputs: BTreeMap<u32, String> = BTreeMap::new();
    let mut of = None;
    for line in text.lines() {
        if let Some(pid) = line.strip_prefix('p') {
            of = pid.parse().ok();
        } else if let (Some(pid), false) = (of, line.starts_with('f')) {
            let input = inputs.entry(pid).or_default();
            input.push_str(line);
            input.push(' ');
        }
    }
    inputs
}

#[cfg(test)]
#[path = "../../tests/unit/family/provider.rs"]
mod tests;
