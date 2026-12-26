// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::collections::{BTreeMap, BTreeSet};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use super::super::commands::reaches;
use super::super::signal;
use super::super::table::{Mark, Process, Table, parse, processes, processes_with_resident, table};
use super::{Judgement, Large, MemoryWatch, Outgrown, commands, seen, under, without_background};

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
fn spares_what_lervo_runs() {
    let mut table = running();
    table.get_mut(&22).unwrap().mark = Mark::Background;
    let members = BTreeSet::from([21, 22, 23]);
    let spared = without_background(members, &table);
    assert_eq!(spared, BTreeSet::from([21, 23]));
}

#[test]
fn takes_nothing_for_a_command_that_ended_before_it_was_measured() {
    // The processes of this table ended long ago.
    let large = Large {
        provider: 20,
        command: 21,
        members: seen(&running(), &BTreeMap::new(), &BTreeSet::from([21, 22])),
        limit: 1,
        measure: |_| None,
        table: || None,
    };
    assert!(matches!(large.judge(), Judgement::Within));
}

#[test]
fn measures_a_command_once_when_all_of_it_is_its_own() {
    static MEASURES: AtomicUsize = AtomicUsize::new(0);
    // Nothing of this table runs, so nothing of it is Lervo's own.
    let large = Large {
        provider: 20,
        command: 21,
        members: seen(&running(), &BTreeMap::new(), &BTreeSet::from([21, 22])),
        limit: 1,
        measure: |_| {
            MEASURES.fetch_add(1, Ordering::Relaxed);
            Some(2)
        },
        table: || Some(running()),
    };
    assert!(matches!(large.judge(), Judgement::Outgrown(_)));
    assert_eq!(MEASURES.load(Ordering::Relaxed), 1);
}

/// Some of what was measured may be Lervo's own, so a command over its limit is neither ended nor
/// within it while nobody can tell.
#[test]
fn a_command_over_its_limit_is_unmeasured_while_nobody_reads_the_processes() {
    let large = Large {
        provider: 20,
        command: 21,
        members: seen(&running(), &BTreeMap::new(), &BTreeSet::from([21, 22])),
        limit: 1,
        measure: |_| Some(2),
        table: || None,
    };
    assert!(matches!(large.judge(), Judgement::Unmeasured));
}

/// A provider of a test. Nothing it started runs on after the test, a failed one included.
struct Running {
    first: Child,
    /// The command that leads a kernel session, once it is known.
    command: Option<u32>,
}

impl Running {
    fn start(provider: &mut Command) -> Self {
        let first = provider.stdin(Stdio::piped()).spawn().unwrap();
        Self {
            first,
            command: None,
        }
    }

    fn id(&self) -> u32 {
        self.first.id()
    }

    /// Waits until what the provider started holds `bytes` resident, and tells its one command.
    fn holding(&mut self, bytes: u64) -> u32 {
        let until = Instant::now() + Duration::from_secs(30);
        loop {
            let (table, resident) = processes_with_resident().unwrap();
            let mut children = table.iter().filter(|(_, child)| child.parent == self.id());
            self.command = children.next().map(|(pid, _)| *pid);
            if under(&table, &resident, self.id()) >= bytes {
                return self.command.unwrap();
            }
            assert!(Instant::now() < until, "nothing held that much");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// What the provider started and still runs.
    fn started(&self) -> Vec<u32> {
        let table = processes().unwrap_or_default();
        let led = |process: &Process| self.command.is_some() && process.session == self.command;
        let started = table.iter().filter(|(pid, process)| {
            let under = **pid != self.id() && reaches(&table, self.id(), **pid);
            !process.ended && (under || led(process))
        });
        started.map(|(pid, _)| *pid).collect()
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        for _ in 0..20 {
            let started = self.started();
            if started.is_empty() {
                break;
            }
            signal(&started, nix::sys::signal::Signal::SIGKILL);
            std::thread::sleep(Duration::from_millis(20));
        }
        let _ = self.first.kill();
        let _ = self.first.wait();
    }
}

/// The script of a provider that waits for its input and runs `commands`, each in the background.
fn script(commands: &[&str]) -> String {
    let mut script = String::new();
    for command in commands {
        script.push_str("/bin/sh -c '");
        script.push_str(command);
        script.push_str("' </dev/null >/dev/null 2>&1 & ");
    }
    script.push_str("read -r end; kill -9 $(jobs -p) 2>/dev/null; wait");
    script
}

fn provider(commands: &[&str]) -> Running {
    let mut provider = Command::new("/bin/bash");
    Running::start(provider.args(["-c", &script(commands)]))
}

/// A provider whose one command is the Python `program`, which leads a kernel session.
fn python(program: &str) -> Running {
    let program = format!("import os, signal, subprocess, sys, time\nos.setsid()\n{program}");
    let mut provider = Command::new("/bin/bash");
    provider
        .args(["-c", "python3 -c \"$1\" </dev/null & read -r end", "-"])
        .arg(program);
    Running::start(&mut provider)
}

/// The running processes of the kernel session that the one command of `provider` led.
fn session(leader: u32) -> Vec<u32> {
    let table = processes().unwrap();
    let within = |process: &Process| process.session == Some(leader) && !process.ended;
    let within = table.iter().filter(|(_, process)| within(process));
    within.map(|(pid, _)| *pid).collect()
}

/// Holds about 60 MB, stopped, and starts nothing of its own. A shell variable takes seconds of
/// processor time to fill with as much, which a busy computer stretches past what a test waits.
const HOLDS: &str = "exec python3 -c \"import os, signal; held = bytes([1]) * 60_000_000; \
                     os.kill(os.getpid(), signal.SIGSTOP)\"";

fn outgrown(watch: &mut MemoryWatch, provider: u32) -> Outgrown {
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        for large in watch.look(&[provider]).unwrap().large {
            assert_eq!(large.provider, provider);
            if let Judgement::Outgrown(outgrown) = large.judge() {
                return outgrown;
            }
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
    assert!(outgrown.end(Duration::from_millis(200)));
    assert_eq!(children(provider.id()), 1);
    assert!(provider.first.try_wait().unwrap().is_none());
}

#[test]
fn leaves_commands_within_the_limit() {
    let provider = provider(&["kill -STOP $$; true", "kill -STOP $$; true"]);
    let look = MemoryWatch::new(200 * MEGABYTE)
        .look(&[provider.id()])
        .unwrap();
    assert!(!look.near && look.large.is_empty());
}

#[test]
fn ends_no_provider_behind_a_wrapper_and_only_its_command_that_outgrew() {
    let mut wrapper = Command::new("/bin/bash");
    wrapper
        .args(["-c", "/bin/bash -c \"$1\"; true", "-"])
        .arg(script(&[HOLDS, "kill -STOP $$; true"]));
    let wrapper = Running::start(&mut wrapper);
    let outgrown = outgrown(&mut MemoryWatch::new(40 * MEGABYTE), wrapper.id());
    assert!(outgrown.end(Duration::from_millis(200)));
    let table = processes().unwrap();
    let mut behind = table
        .iter()
        .filter(|(_, child)| child.parent == wrapper.id());
    let (provider, _) = behind.next().unwrap();
    assert_eq!(children(*provider), 1);
}

#[test]
fn judges_nothing_that_may_be_the_provider() {
    let mut provider = provider(&[HOLDS]);
    provider.holding(55 * MEGABYTE);
    let mut watch = MemoryWatch::new(40 * MEGABYTE);
    watch.inputs = |_| BTreeMap::new();
    let look = watch.look(&[provider.id()]).unwrap();
    assert!(look.near && look.unsure && look.large.is_empty());
}

#[test]
fn says_of_a_command_that_nobody_could_measure_it() {
    let mut provider = provider(&[HOLDS]);
    provider.holding(55 * MEGABYTE);
    let mut watch = MemoryWatch::new(40 * MEGABYTE);
    watch.measure = |_| None;
    assert!(matches!(
        &judged(watch, provider.id())[..],
        [Judgement::Unmeasured]
    ));
}

/// What `watch` says of each large command of `provider` in one look.
fn judged(mut watch: MemoryWatch, provider: u32) -> Vec<Judgement> {
    let look = watch.look(&[provider]).unwrap();
    assert!(look.near && !look.unsure);
    look.large.into_iter().map(Large::judge).collect()
}

#[test]
fn counts_shared_memory_once() {
    let mut provider = python(
        "held = bytearray(60_000_000)\nheld[::4096] = b'x' * len(held[::4096])\n\
         for _ in range(4):\n    if os.fork() == 0:\n        sum(held[::4096])\n        \
         break\ntime.sleep(60)",
    );
    provider.holding(250 * MEGABYTE);
    let judged = judged(MemoryWatch::new(150 * MEGABYTE), provider.id());
    assert!(matches!(&judged[..], [Judgement::Within]));
}

/// Python that starts a program Lervo runs behind a session, which runs `{}`.
const BEHIND: &str = "subprocess.Popen([sys.executable, '-c', \"{}\"], \
                      env=dict(os.environ, LERVO_BACKGROUND='1'))\n";

#[test]
fn counts_nothing_that_lervo_runs_behind_a_session() {
    let behind = BEHIND.replace(
        "{}",
        "import time; held = b'x' * 60_000_000; time.sleep(60)",
    );
    let mut provider = python(&format!("{behind}time.sleep(60)"));
    provider.holding(60 * MEGABYTE);
    let judged = judged(MemoryWatch::new(40 * MEGABYTE), provider.id());
    assert!(matches!(&judged[..], [Judgement::Within]));
}

#[test]
fn kills_what_ignores_the_request_with_what_it_starts_meanwhile_and_spares_lervos_own() {
    let sleeps = "import time; time.sleep(60)";
    let behind = BEHIND.replace("{}", sleeps);
    let mut provider = python(&format!(
        "{behind}signal.signal(signal.SIGTERM, lambda *_: \
         subprocess.Popen([sys.executable, '-c', '{sleeps}']))\n\
         held = b'x' * 60_000_000\nfor _ in range(60): time.sleep(1)",
    ));
    let command = provider.holding(60 * MEGABYTE);
    let before = session(command);
    let outgrown = outgrown(&mut MemoryWatch::new(40 * MEGABYTE), provider.id());
    let asked = Instant::now();
    assert!(outgrown.end(Duration::from_secs(1)));
    assert!(asked.elapsed() >= Duration::from_secs(1));
    let left = session(command);
    assert_eq!((before.len(), left.len()), (2, 1));
    assert!(before.contains(&left[0]) && left[0] != command);
}

/// A command that holds about 60 MB and ends when it is asked to.
const ENDS_WHEN_ASKED: &str = "held = b'x' * 60_000_000\ntime.sleep(60)";

#[test]
fn waits_for_a_command_that_ends_when_asked_no_longer_than_it_runs() {
    let provider = python(ENDS_WHEN_ASKED);
    let outgrown = outgrown(&mut MemoryWatch::new(40 * MEGABYTE), provider.id());
    let asked = Instant::now();
    assert!(outgrown.end(Duration::from_secs(20)));
    assert!(asked.elapsed() < Duration::from_secs(10));
    assert_eq!(children(provider.id()), 0);
}

#[test]
fn takes_no_command_for_ended_while_nobody_reads_the_processes() {
    static LOOKS: AtomicUsize = AtomicUsize::new(0);
    let provider = python(ENDS_WHEN_ASKED);
    let mut outgrown = outgrown(&mut MemoryWatch::new(40 * MEGABYTE), provider.id());
    outgrown.table = || match LOOKS.fetch_add(1, Ordering::Relaxed) {
        0 => None,
        _ => table(),
    };
    assert!(outgrown.end(Duration::from_secs(20)));
    assert!(LOOKS.load(Ordering::Relaxed) > 1);
}

#[test]
fn says_that_a_command_may_still_run_when_nobody_reads_the_processes_in_time() {
    let provider = python(
        "signal.signal(signal.SIGTERM, signal.SIG_IGN)\nheld = b'x' * 60_000_000\ntime.sleep(60)",
    );
    let mut outgrown = outgrown(&mut MemoryWatch::new(40 * MEGABYTE), provider.id());
    outgrown.table = || None;
    let grace = Duration::from_millis(300);
    let asked = Instant::now();
    assert!(!outgrown.end(grace));
    assert!(asked.elapsed() >= grace);
    assert_eq!(children(provider.id()), 1);
}
