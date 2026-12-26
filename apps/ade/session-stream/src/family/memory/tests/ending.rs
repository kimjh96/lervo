//! How a command that outgrew its limit ends: what it is asked, how long it is waited for, what is
//! killed, and what of Lervo's own runs on.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use super::super::MemoryWatch;
use super::{BEHIND, MEGABYTE, Table, children, outgrown, python, session, table};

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

#[test]
fn spares_a_program_of_lervos_whose_mark_shows_late() {
    // The fork is seen as the command's own until it becomes the program that carries the mark.
    let mut provider = python(
        "def start(*_):\n    if os.fork() == 0:\n        time.sleep(0.4)\n        \
         os.execve(sys.executable, [sys.executable, '-c', 'import time; time.sleep(60)'], \
         behind)\n\
         signal.signal(signal.SIGTERM, start)\nheld = b'x' * 60_000_000\n\
         for _ in range(60): time.sleep(1)",
    );
    let command = provider.holding(60 * MEGABYTE);
    let outgrown = outgrown(&mut MemoryWatch::new(40 * MEGABYTE), provider.id());
    assert!(outgrown.end(Duration::from_secs(2)));
    let left = session(command);
    assert!(left.len() == 1 && left[0] != command);
}

#[test]
fn looks_again_soon_at_a_command_that_ends_a_while_after_it_was_asked() {
    let provider = python(
        "signal.signal(signal.SIGTERM, lambda *_: (time.sleep(0.5), os._exit(0)))\n\
         held = b'x' * 60_000_000\ntime.sleep(60)",
    );
    let outgrown = outgrown(&mut MemoryWatch::new(40 * MEGABYTE), provider.id());
    let asked = Instant::now();
    assert!(outgrown.end(Duration::from_secs(20)));
    assert!(asked.elapsed() < Duration::from_secs(10));
    assert_eq!(children(provider.id()), 0);
}

#[test]
fn kills_again_what_shows_only_after_the_first_kill() {
    static COMMAND: AtomicU32 = AtomicU32::new(0);
    let mut provider = python(
        "signal.signal(signal.SIGTERM, signal.SIG_IGN)\nos.fork()\n\
         held = b'x' * 60_000_000\ntime.sleep(60)",
    );
    let command = provider.holding(110 * MEGABYTE);
    assert_eq!(session(command).len(), 2);
    COMMAND.store(command, Ordering::Relaxed);
    let mut outgrown = outgrown(&mut MemoryWatch::new(40 * MEGABYTE), provider.id());
    outgrown.table = || {
        let command = COMMAND.load(Ordering::Relaxed);
        let mut now = table()?;
        if now.get(&command).is_some_and(|process| !process.ended) {
            now.retain(|pid, process| *pid == command || process.session != Some(command));
        }
        Some(now)
    };
    assert!(outgrown.end(Duration::from_millis(200)));
    assert!(session(command).is_empty());
}

#[test]
fn gives_up_on_a_command_that_no_kill_ends() {
    static BEFORE: OnceLock<Table> = OnceLock::new();
    static LOOKS: AtomicUsize = AtomicUsize::new(0);
    let provider = python(ENDS_WHEN_ASKED);
    let mut outgrown = outgrown(&mut MemoryWatch::new(40 * MEGABYTE), provider.id());
    BEFORE.set(table().unwrap()).ok().unwrap();
    // It shows as running for far more looks than there are rounds, and then as it is.
    outgrown.table = || match LOOKS.fetch_add(1, Ordering::Relaxed) {
        0..50 => BEFORE.get().cloned(),
        _ => table(),
    };
    assert!(!outgrown.end(Duration::ZERO));
}
