//! Which processes the provider is. The session host starts one, and that one may only run the
//! provider, as a version manager's wrapper does while it stays. A wrapper hands on the input it
//! was given, which the session host writes to; a tool server or a command gets one of its own. So
//! the provider is the first process with those that read the same input, and no name counts.

use std::collections::{BTreeMap, BTreeSet};
#[cfg(target_os = "macos")]
use std::path::PathBuf;
#[cfg(any(target_os = "macos", all(unix, test)))]
use std::{
    io::Read,
    process::{Command, Stdio},
    sync::mpsc,
    time::Instant,
};

use super::table::{Process, Table};

/// The system's program that tells what a process has open.
#[cfg(target_os = "macos")]
const LSOF: &str = "/usr/sbin/lsof";
/// How long one look may take to ask it. A session's end waits for the look under way, so this is
/// half of the 8 seconds a stop has. Behind a wrapper one look asks three times, and on a Mac with
/// a load of 25 to 33 the slowest of 318 answers took 0.83 seconds.
#[cfg(target_os = "macos")]
const LONGEST_ASKING: std::time::Duration = std::time::Duration::from_secs(4);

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

/// Tells what processes read as their standard input.
#[derive(Clone, Debug)]
#[cfg_attr(not(target_os = "macos"), derive(Default))]
pub struct Inputs {
    #[cfg(target_os = "macos")]
    lsof: PathBuf,
}

#[cfg(target_os = "macos")]
impl Default for Inputs {
    fn default() -> Self {
        Self::told_by(PathBuf::from(LSOF))
    }
}

#[cfg(target_os = "macos")]
impl Inputs {
    /// Asks the program at `lsof`, which takes the arguments of the system's `lsof`.
    #[must_use]
    pub fn told_by(lsof: PathBuf) -> Self {
        Self { lsof }
    }

    /// For one look, which starts now: what each of the given processes reads, for those the system
    /// tells of. All the look asks together takes no longer than `LONGEST_ASKING`; what it is not
    /// told by then is unknown. Reading it from the kernel directly would take unsafe code, which
    /// this workspace forbids.
    pub(super) fn for_a_look(&self) -> impl Fn(&[u32]) -> BTreeMap<u32, String> + '_ {
        let until = Instant::now() + LONGEST_ASKING;
        move |processes| {
            let pids: Vec<String> = processes.iter().map(u32::to_string).collect();
            let mut lsof = Command::new(&self.lsof);
            // `-b` and `-w` keep it from waiting for a file system that does not answer.
            lsof.args(["-b", "-w", "-n", "-P", "-a", "-d", "0", "-F", "ptdn", "-p"])
                .arg(pids.join(","));
            // It also fails when one of the processes ended, and still tells of the others.
            let told = told_until(&mut lsof, until);
            told.map_or_else(BTreeMap::new, |text| parse(&text))
        }
    }
}

#[cfg(not(target_os = "macos"))]
impl Inputs {
    /// For one look: what each of the given processes reads, for those the system tells of.
    pub(super) fn for_a_look(&self) -> impl Fn(&[u32]) -> BTreeMap<u32, String> + '_ {
        |processes| {
            let input = |pid: &u32| {
                let input = std::fs::read_link(format!("/proc/{pid}/fd/0")).ok()?;
                Some((*pid, input.to_string_lossy().into_owned()))
            };
            processes.iter().filter_map(input).collect()
        }
    }
}

/// What `program` writes until it closes its output, or `None` when it has not by `until`: a part
/// may end inside a line. It is stopped then, and nothing waits for it to be gone.
#[cfg(any(target_os = "macos", all(unix, test)))]
fn told_until(program: &mut Command, until: Instant) -> Option<String> {
    let mut running = program
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut output = running.stdout.take()?;
    let (told, bytes) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if output.read_to_end(&mut bytes).is_ok() {
            let _ = told.send(bytes);
        }
    });
    let bytes = bytes.recv_timeout(until.saturating_duration_since(Instant::now()));
    let _ = running.kill();
    std::thread::spawn(move || running.wait());
    Some(String::from_utf8_lossy(&bytes.ok()?).into_owned())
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
