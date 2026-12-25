use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};

use super::super::table::{Table, parse as table};
#[cfg(unix)]
use super::{Command, Instant, told_until};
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
fn reads_the_inputs_of_several_processes() {
    let inputs = parse("p7\nf0\ntPIPE\nd0x1\nn->0x2\np8\nf0\ntCHR\nn/dev/null\n");
    assert_eq!(inputs[&7], "tPIPE d0x1 n->0x2 ");
    assert_eq!(inputs[&8], "tCHR n/dev/null ");
}

/// A shell that runs `script`.
#[cfg(unix)]
fn shell(script: &str) -> Command {
    let mut shell = Command::new("/bin/sh");
    shell.args(["-c", script]);
    shell
}

#[cfg(unix)]
#[test]
fn hears_a_program_out_that_failed_before_its_time() {
    let until = Instant::now() + std::time::Duration::from_secs(30);
    let told = told_until(&mut shell("echo p7; sleep 0.2; echo f0; exit 1"), until);
    assert_eq!(told.unwrap(), "p7\nf0\n");
}

#[cfg(unix)]
#[test]
fn is_told_nothing_by_a_program_that_does_not_end_in_time() {
    let started = Instant::now();
    let until = started + std::time::Duration::from_millis(300);
    assert_eq!(
        told_until(&mut shell("echo p7; exec sleep 60"), until),
        None
    );
    assert!(Instant::now() >= until);
    assert!(started.elapsed() < std::time::Duration::from_secs(30));
}

#[cfg(target_os = "macos")]
#[test]
fn is_unsure_of_every_child_when_lsof_does_not_answer_the_look_in_time() {
    use std::os::unix::fs::PermissionsExt;

    let directory = tempfile::tempdir().unwrap();
    let lsof = directory.path().join("lsof");
    std::fs::write(&lsof, "#!/bin/sh\nexec sleep 60\n").unwrap();
    std::fs::set_permissions(&lsof, std::fs::Permissions::from_mode(0o755)).unwrap();
    let inputs = super::Inputs::told_by(lsof);
    let started = Instant::now();
    let look = inputs.for_a_look();
    let found = Provider::default().processes(&wrapped(), 20, &look);
    assert_eq!(found.is, BTreeSet::from([20]));
    assert_eq!(found.unsure, BTreeSet::from([21]));
    // What it asks next in the same look has no time of its own.
    assert!(started.elapsed() >= super::LONGEST_ASKING);
    let asked_again = Instant::now();
    assert!(look(&[20]).is_empty());
    assert!(asked_again.elapsed() < super::LONGEST_ASKING);
}
