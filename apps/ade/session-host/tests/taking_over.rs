//! The real session host program replaced by an installed one while a turn runs (session-host
//! protocol, "Taking over in place"): the turn goes on in the same provider, and the turn that
//! waits behind it is given once.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

mod place;

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use place::{Place, copy_program, started_before};

/// The session host this test builds.
const PROGRAM: &str = env!("CARGO_BIN_EXE_lervo-session-host");
/// The bound the protocol states: 75 s to find an installed file and 30 s to gather.
const BOUND: Duration = Duration::from_secs(105);

/// Puts a file at `path`, as an install does, that names another version and is otherwise the
/// session host this test builds. `after_asked` runs once it said that it can take over.
fn install(path: &Path, after_asked: &str) {
    let script = format!(
        "#!/bin/sh\nif [ \"$1\" = --version ]; then echo 'lervo-session-host 99.0.0'; exit; fi\nif [ \"$1\" = --hand-over-format ]; then '{PROGRAM}' \"$1\"; {after_asked}; exit; fi\nexec '{PROGRAM}' \"$@\"\n"
    );
    // The script starts the program this test builds, which can be a new file as well.
    started_before(Path::new(PROGRAM));
    let source = path.with_extension("source");
    std::fs::write(&source, script).unwrap();
    std::fs::set_permissions(&source, std::fs::Permissions::from_mode(0o755)).unwrap();
    let staged = path.with_extension("new");
    copy_program(&source, &staged);
    started_before(&staged);
    std::fs::rename(staged, path).unwrap();
}

/// Waits until the diagnostics log names `event`, at most the bound.
fn within_bound(place: &Place, event: &str) {
    within(BOUND, place, event);
}

/// Waits until the diagnostics log names `event`, at most `longest`.
fn within(longest: Duration, place: &Place, event: &str) {
    let installed = Instant::now();
    while place.lines("state/diagnostics.log", event).is_empty() {
        assert!(installed.elapsed() < longest, "no {event}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[test]
fn an_installed_program_takes_over_while_a_turn_runs() {
    let place = Place::new();
    let program = place.file("lervo-session-host");
    copy_program(Path::new(PROGRAM), &program);
    let mut host = place.start(&program, "next");
    place.until("core.log", r#""outcome":"written""#, 1);
    place.until("provider.log", "turn", 1);

    install(&program, ":");
    within_bound(&place, "host.taken_over");
    // One process all along, and the first turn still runs in it.
    assert_eq!(host.0.try_wait().unwrap(), None);
    place.until("core.log", "turns.watch", 2);
    let asked = place.lines("core.log", "turns.watch");
    assert!(asked[1].contains("ses_cut"), "{asked:?}");
    assert_eq!(place.lines("provider.log", "").len(), 1);
    assert!(!place.file("state/session-host.handover.json").exists());

    // The provider ends its turn; the program that took over reads it and gives the next turn.
    std::fs::write(place.file("go"), "").unwrap();
    place.until("provider.log", "turn", 2);
    place.until("core.log", r#""outcome":"written""#, 2);
    std::thread::sleep(Duration::from_millis(500));
    let given = place.lines("provider.log", "");
    assert_eq!(given.len(), 2, "each turn once: {given:?}");
    assert_eq!(given[0], given[1], "the same provider read both");
    assert_eq!(
        place.lines("core.log", "session.exited"),
        Vec::<String>::new()
    );
}

#[test]
fn a_turn_goes_on_in_the_old_program_when_the_new_one_does_not_start() {
    let place = Place::new();
    let program = place.file("lervo-session-host");
    copy_program(Path::new(PROGRAM), &program);
    let mut host = place.start(&program, "next");
    place.until("core.log", r#""outcome":"written""#, 1);
    place.until("provider.log", "turn", 1);

    // The file is gone by the time the session host starts it.
    install(&program, "rm \"$0\"");
    within_bound(&place, "host.in_place_put_off");
    let put_off = place.lines("state/diagnostics.log", "host.in_place_put_off");
    assert!(put_off[0].contains("replace_failed"), "{put_off:?}");
    assert!(!place.file("state/session-host.handover.json").exists());
    assert_eq!(
        place.lines("state/diagnostics.log", "host.files_still_lent"),
        Vec::<String>::new()
    );

    // The provider still runs its turn, and what it writes is still read.
    std::fs::write(place.file("go"), "").unwrap();
    place.until("core.log", "decoder.output", 1);
    assert_eq!(host.0.try_wait().unwrap(), None);
    assert_eq!(place.lines("provider.log", "").len(), 1);
    assert_eq!(
        place.lines("core.log", "session.exited"),
        Vec::<String>::new()
    );
}

#[test]
fn a_takeover_put_off_names_the_session_that_did_not_stand_still() {
    let place = Place::new();
    let program = place.file("lervo-session-host");
    copy_program(Path::new(PROGRAM), &program);
    // The provider stops in the middle of a line.
    let provider = "read line; printf half; while [ -d \"$(dirname \"$0\")\" ]; do sleep 1; done\n";
    std::fs::write(place.file("provider.sh"), provider).unwrap();
    let _host = place.start(&program, "own");
    place.until("core.log", "decoder.output", 1);
    install(&program, ":");
    // The session is waited for up to the end of the bound, and the log is written after it.
    let written = Duration::from_secs(15);
    within(BOUND + written, &place, "host.in_place_put_off");
    let put_off = place.lines("state/diagnostics.log", "host.in_place_put_off");
    assert!(put_off[0].contains("sessions_busy"), "{put_off:?}");
    let waited = place.lines("state/diagnostics.log", "host.in_place_waited_for");
    assert_eq!(waited.len(), 1, "{waited:?}");
    assert!(waited[0].contains(r#""session":"ses_cut""#), "{waited:?}");
    assert!(
        waited[0].contains(r#""condition":"line_open""#),
        "{waited:?}"
    );
}

#[test]
fn a_session_host_that_was_not_replaced_outlives_a_provider_that_closed_its_input() {
    let place = Place::new();
    let program = place.file("lervo-session-host");
    copy_program(Path::new(PROGRAM), &program);
    // The provider ends its turn with its input closed, so the next turn is written to nobody.
    let provider = "d=$(dirname \"$0\"); read line; echo turn >> $d/provider.log
while [ -d $d ] && [ ! -e $d/go ]; do sleep 0.1; done
exec 0<&-; echo done; while [ -d $d ]; do sleep 1; done\n";
    std::fs::write(place.file("provider.sh"), provider).unwrap();
    let mut host = place.start(&program, "own");
    place.until("provider.log", "turn", 1);
    install(&program, "rm \"$0\"");
    within_bound(&place, "host.replace_failed");

    std::fs::write(place.file("go"), "").unwrap();
    place.until("core.log", "decoder.send", 2);
    std::thread::sleep(Duration::from_secs(2));
    assert_eq!(host.0.try_wait().unwrap(), None);
}

#[test]
fn a_session_taken_over_still_ends_what_its_finished_command_left() {
    let place = Place::new();
    let program = place.file("lervo-session-host");
    copy_program(Path::new(PROGRAM), &program);
    // A command in a kernel session of its own leaves a program of the system, whose environment
    // macOS shows to nobody: only a look while the command ran knows whose it is.
    let provider = "d=$(dirname \"$0\"); echo $$ > $d/provider.pid
read line; echo turn >> $d/provider.log
perl -MPOSIX -e 'setsid(); exec @ARGV' sh -c \"nohup /bin/sleep 400 > /dev/null 2>&1 < /dev/null &
echo \\$! > $d/left.pid; while [ -d $d ] && [ ! -e $d/stop ]; do sleep 0.1; done\" &
while [ -d $d ] && [ ! -s $d/left.pid ]; do sleep 0.1; done
sleep 1; echo done
while read line; do echo turn >> $d/provider.log; done\n";
    std::fs::write(place.file("provider.sh"), provider).unwrap();
    let _host = place.start(&program, "own");
    place.until("left.pid", "", 1);
    let left = Left(place.lines("left.pid", "")[0].clone());
    place.until("provider.log", "turn", 2);
    // The end of the first turn was looked at by then; no entry says so.
    std::thread::sleep(Duration::from_secs(3));
    std::fs::write(place.file("stop"), "").unwrap();
    // The session ends below before the new program's core said what it takes.
    std::fs::write(place.file("late"), "").unwrap();
    install(&program, ":");
    within_bound(&place, "host.taken_over");
    assert!(left.runs(), "it ended before its session did");

    send("-KILL", &place.lines("provider.pid", "")[0]);
    place.until("core.log", "session.exited", 1);
    for _ in 0..100 {
        if !left.runs() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("it still runs after its session ended");
}

/// A program a command left, ended with the test, also one that fails.
struct Left(String);

impl Left {
    fn runs(&self) -> bool {
        send("-0", &self.0)
    }
}

impl Drop for Left {
    fn drop(&mut self) {
        send("-KILL", &self.0);
    }
}

/// Sends `signal` to the process `pid`, and answers whether it was there.
fn send(signal: &str, pid: &str) -> bool {
    let mut kill = Command::new("kill");
    kill.args([signal, pid]).stderr(Stdio::null());
    kill.status().unwrap().success()
}
