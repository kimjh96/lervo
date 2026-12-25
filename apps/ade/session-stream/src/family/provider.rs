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
    /// Those that read the input of the first process when the system last told, each with its
    /// start time. They are asked again at each look: one that a look met before it got its own
    /// input is put right by the next. When nobody tells, they stay what they were.
    together: BTreeMap<u32, String>,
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
        for known in [&mut self.apart, &mut self.together] {
            known.retain(|pid, started| {
                table.get(pid).is_some_and(|process| same(process, started))
            });
        }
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
            let input = read.get(&first);
            let known = provider.len();
            unsure.clear();
            for pid in ask.into_iter().filter(|pid| *pid != first) {
                let started = table[&pid].started.clone();
                match input.zip(read.get(&pid)) {
                    Some((input, its)) if input == its => {
                        self.together.insert(pid, started);
                        provider.insert(pid);
                    }
                    Some(_) => {
                        self.together.remove(&pid);
                        self.apart.insert(pid, started);
                    }
                    None if self.together.contains_key(&pid) => {
                        provider.insert(pid);
                    }
                    None => {
                        unsure.insert(pid);
                    }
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
mod tests {
    use std::cell::RefCell;
    use std::collections::{BTreeMap, BTreeSet};

    use super::super::table::{Table, parse as table};
    use super::{Found, Provider, parse};

    /// 20 runs 21, which runs 22, and each reads what the session host writes. 23 is a tool server
    /// and 24 a command that was given the same input, but leads a kernel session.
    fn wrapped() -> Table {
        let mut wrapped = table(
            "20 10 20 S Wed Dec  2 20:01:00 2026\n21 20 20 S Wed Dec  2 20:01:01 2026\n\
             22 21 20 S Wed Dec  2 20:01:02 2026\n23 22 20 S Wed Dec  2 20:01:03 2026\n\
             24 22 24 S Wed Dec  2 20:01:04 2026\n",
        );
        for (pid, process) in &mut wrapped {
            process.session = Some(if *pid == 24 { 24 } else { 10 });
        }
        wrapped
    }

    #[test]
    fn follows_the_input_and_asks_of_no_other_child_twice() {
        let asked = RefCell::new(Vec::new());
        let inputs = |pids: &[u32]| {
            asked.borrow_mut().extend_from_slice(pids);
            let input = |pid: &u32| (*pid, if *pid == 23 { "own" } else { "host" }.to_owned());
            pids.iter().map(input).collect()
        };
        let mut provider = Provider::default();
        let found = provider.processes(&wrapped(), 20, inputs);
        assert_eq!(found.is, BTreeSet::from([20, 21, 22]));
        assert!(found.unsure.is_empty());
        asked.borrow_mut().clear();
        assert_eq!(provider.processes(&wrapped(), 20, inputs), found);
        assert!(!asked.borrow().contains(&23) && !asked.borrow().contains(&24));
    }

    #[test]
    fn is_unsure_of_each_child_whose_input_nobody_tells() {
        let found = |inputs: fn(&[u32]) -> BTreeMap<u32, String>| {
            Provider::default().processes(&wrapped(), 20, inputs)
        };
        let of = |is: &[u32], unsure: &[u32]| Found {
            is: is.iter().copied().collect(),
            unsure: unsure.iter().copied().collect(),
        };
        assert_eq!(found(|_| BTreeMap::new()), of(&[20], &[21]));
        let but_22 = |pids: &[u32]| {
            let told = pids.iter().filter(|pid| **pid != 22);
            told.map(|pid| (*pid, "host".to_owned())).collect()
        };
        assert_eq!(found(but_22), of(&[20, 21], &[22]));
    }

    #[test]
    fn keeps_what_a_look_told_when_a_later_one_tells_nothing() {
        let mut provider = Provider::default();
        let told = |own: u32| {
            move |pids: &[u32]| -> BTreeMap<u32, String> {
                let input = |pid: &u32| (*pid, if *pid == own { "own" } else { "host" }.to_owned());
                pids.iter().map(input).collect()
            }
        };
        let sure = provider.processes(&wrapped(), 20, told(23));
        assert_eq!(
            provider.processes(&wrapped(), 20, |_| BTreeMap::new()),
            sure
        );
        // Another process of the same number is asked for itself.
        let mut later = wrapped();
        later.get_mut(&22).unwrap().started = "later".to_owned();
        let found = provider.processes(&later, 20, |_| BTreeMap::new());
        assert_eq!(found.is, BTreeSet::from([20, 21]));
        assert_eq!(found.unsure, BTreeSet::from([22]));
        // A look met 23 before it got its own input, and the next puts that right for good.
        let mut provider = Provider::default();
        let met = provider.processes(&wrapped(), 20, told(0));
        assert!(met.is.contains(&23));
        for inputs in [told(23), told(0)] {
            assert_eq!(provider.processes(&wrapped(), 20, inputs), sure);
        }
        assert_eq!(
            provider.processes(&wrapped(), 20, |_| BTreeMap::new()),
            sure
        );
    }

    #[test]
    fn reads_the_inputs_of_several_processes() {
        let inputs = parse("p7\nf0\ntPIPE\nd0x1\nn->0x2\np8\nf0\ntCHR\nn/dev/null\n");
        assert_eq!(inputs[&7], "tPIPE d0x1 n->0x2 ");
        assert_eq!(inputs[&8], "tCHR n/dev/null ");
    }
}
