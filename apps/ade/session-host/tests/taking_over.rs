//! The real session host program replaced by an installed one while a turn runs (session-host
//! protocol, "Taking over in place"): the turn goes on in the same provider, and the turn that
//! waits behind it is given once.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

mod place;

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::{Duration, Instant};

use place::Place;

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
    let staged = path.with_extension("new");
    std::fs::write(&staged, script).unwrap();
    std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::rename(staged, path).unwrap();
}

/// Waits until the diagnostics log names `event`, at most the bound.
fn within_bound(place: &Place, event: &str) {
    let installed = Instant::now();
    while place.lines("state/diagnostics.log", event).is_empty() {
        assert!(installed.elapsed() < BOUND, "no {event}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[test]
fn an_installed_program_takes_over_while_a_turn_runs() {
    let place = Place::new();
    let program = place.file("lervo-session-host");
    std::fs::copy(PROGRAM, &program).unwrap();
    let mut host = place.start(&program, "next");
    place.until("core.log", r#""outcome":"written""#, 1);
    place.until("provider.log", "turn", 1);

    install(&program, ":");
    let installed = Instant::now();
    while place
        .lines("state/diagnostics.log", "host.taken_over")
        .is_empty()
    {
        assert!(installed.elapsed() < BOUND, "nothing took over");
        std::thread::sleep(Duration::from_millis(100));
    }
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
    std::fs::copy(PROGRAM, &program).unwrap();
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
