// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::collections::{BTreeMap, BTreeSet};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use super::super::table::{Process, Table, parse, processes};
use super::{MemoryWatch, Outgrown, commands, parse_footprint, under};

const MEGABYTE: u64 = 1024 * 1024;

/// The provider 20 with the command 21, whose helper 23 left its line of parents, the tool server
/// 30, and 40 of nobody.
fn running() -> Table {
    let mut table = parse(
        "20 10 20 S Wed Dec  2 20:01:00 2026 node\n21 20 21 S Wed Dec  2 20:02:00 2026 zsh\n\
         22 21 21 S Wed Dec  2 20:02:01 2026 Python\n23 1 21 S Wed Dec  2 20:02:02 2026 Python\n\
         30 20 20 S Wed Dec  2 20:01:01 2026 node\n40 1 40 S Wed Dec  2 20:00:00 2026 Safari\n",
    );
    for (pid, process) in &mut table {
        process.session = Some(match pid {
            21..=23 => 21,
            40 => 40,
            _ => 10,
        });
    }
    table
}

#[test]
fn counts_a_helper_that_left_its_parents_to_its_command() {
    let commands = commands(&running(), &BTreeSet::from([20]));
    let expected = [
        (21, BTreeSet::from([21, 22, 23])),
        (30, BTreeSet::from([30])),
    ];
    assert_eq!(commands, BTreeMap::from(expected));
}

#[test]
fn sums_what_a_provider_started_and_not_the_provider() {
    let resident = running().keys().map(|pid| (*pid, 1)).collect();
    assert_eq!(under(&running(), &resident, 20), 4);
}

#[test]
fn reads_the_summary_of_several_processes_and_the_line_of_one() {
    let one = "Python [7]: 64-bit    Footprint: 200 B (16384 bytes per page)\n\
               Auxiliary data:\n    phys_footprint: 210 B\n";
    assert_eq!(parse_footprint(one), Some(200));
    let two = format!("{one}{one}\nSummary Footprint: 300 B\n");
    assert_eq!(parse_footprint(&two), Some(300));
    assert_eq!(parse_footprint("footprint: Unable to find pid"), None);
}

/// A provider that waits for its input and runs `commands`, each in the background.
fn provider(commands: &[&str]) -> Child {
    let mut script = String::new();
    for command in commands {
        script.push_str("/bin/sh -c '");
        script.push_str(command);
        script.push_str("' </dev/null >/dev/null 2>&1 & ");
    }
    script.push_str("read -r end; kill -9 $(jobs -p) 2>/dev/null; wait");
    let mut provider = Command::new("/bin/bash");
    provider.args(["-c", &script]).stdin(Stdio::piped());
    provider.spawn().unwrap()
}

/// Holds about 60 MB in a shell variable, stopped, so it leaves no process of its own behind.
const HOLDS: &str = "x=$(head -c 60000000 /dev/zero | tr \"\\0\" x); kill -STOP $$; echo $x";

fn outgrown(watch: &mut MemoryWatch, provider: u32) -> Outgrown {
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        if let Some(outgrown) = watch.look(&[provider]).unwrap().outgrown.pop() {
            return outgrown;
        }
        assert!(Instant::now() < until, "no command outgrew the limit");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn children(provider: u32) -> usize {
    let table = processes().unwrap();
    let running = |process: &&Process| process.parent == provider && !process.ended;
    table.values().filter(running).count()
}

#[test]
fn ends_the_command_that_outgrew_and_no_other() {
    let mut provider = provider(&[HOLDS, "kill -STOP $$; true"]);
    let limit = 40 * MEGABYTE;
    let outgrown = outgrown(&mut MemoryWatch::new(limit), provider.id());
    assert!(outgrown.bytes > limit && outgrown.bytes < 100 * limit);
    assert_eq!(outgrown.provider, provider.id());
    assert!(outgrown.end(Duration::from_millis(200)));
    assert_eq!(children(provider.id()), 1);
    assert!(provider.try_wait().unwrap().is_none());
    drop(provider.stdin.take());
    provider.wait().unwrap();
}

#[test]
fn leaves_commands_within_the_limit() {
    let mut provider = provider(&["kill -STOP $$; true", "kill -STOP $$; true"]);
    let look = MemoryWatch::new(200 * MEGABYTE)
        .look(&[provider.id()])
        .unwrap();
    assert!(!look.near && look.outgrown.is_empty());
    drop(provider.stdin.take());
    provider.wait().unwrap();
}
