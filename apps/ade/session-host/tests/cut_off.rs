//! The real session host program killed in the middle of a turn the core started (core link,
//! "Turns the core starts"): the provider gets no turn twice, and the core hears what became of it.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

mod place;

use std::path::Path;
use std::time::Duration;

use place::{Host, Place};

/// The session host this test builds.
const PROGRAM: &str = env!("CARGO_BIN_EXE_lervo-session-host");

fn start(place: &Place, mode: &str) -> Host {
    place.start(Path::new(PROGRAM), mode)
}

/// Kills the program at once, as a crash or a power cut would end it.
fn kill(mut host: Host) {
    host.0.kill().unwrap();
    host.0.wait().unwrap();
    // Its core and provider see their pipes close.
    std::thread::sleep(Duration::from_millis(500));
}

#[test]
fn starts_a_turn_once_when_it_was_killed_while_the_core_prepared_it() {
    let place = Place::new();
    let host = start(&place, "slow");
    place.until("core.log", "decoder.send", 1);
    kill(host);
    // The provider never had it, so nobody needs to wonder.
    assert_eq!(place.lines("provider.log", ""), Vec::<String>::new());
    let host = start(&place, "plain");
    place.until("core.log", r#""outcome":"written""#, 1);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(place.lines("provider.log", ""), ["turn"]);
    assert_eq!(
        place.lines("core.log", r#""outcome":"unknown""#),
        Vec::<String>::new()
    );
    kill(host);
}

#[test]
fn writes_a_turn_once_when_it_was_killed_before_saving_it() {
    let place = Place::new();
    let host = start(&place, "joining");
    place.until("core.log", "room.join", 1);
    kill(host);
    assert_eq!(place.lines("provider.log", ""), Vec::<String>::new());
    let host = start(&place, "plain");
    place.until("core.log", r#""outcome":"written""#, 1);
    assert_eq!(place.lines("provider.log", ""), ["turn"]);
    kill(host);
}

#[test]
fn writes_no_turn_again_and_calls_it_unknown_when_it_was_killed_while_writing_it() {
    let place = Place::new();
    let host = start(&place, "full");
    place.until("core.log", "decoder.send", 1);
    // Saved, and the pipe is too small for the rest of it.
    place.until("state/turns.json", r#""phase":"writing""#, 1);
    std::thread::sleep(Duration::from_millis(300));
    kill(host);
    let host = start(&place, "plain");
    place.until("core.log", r#""outcome":"unknown""#, 1);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(place.lines("provider.log", ""), Vec::<String>::new());
    assert_eq!(place.lines("core.log", "decoder.send").len(), 1);
    kill(host);
}

#[test]
fn writes_no_turn_again_and_reports_it_when_it_was_killed_before_the_core_heard() {
    let place = Place::new();
    let host = start(&place, "silent");
    place.until("core.log", r#""outcome":"written""#, 1);
    place.until("provider.log", "turn", 1);
    kill(host);
    let host = start(&place, "plain");
    place.until("core.log", r#""outcome":"written""#, 2);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(place.lines("provider.log", ""), ["turn"]);
    assert_eq!(place.lines("core.log", "decoder.send").len(), 1);
    kill(host);
}

#[test]
fn writes_no_turn_again_when_it_was_killed_after_the_core_heard() {
    let place = Place::new();
    let host = start(&place, "knows");
    place.until("core.log", r#""outcome":"written""#, 1);
    place.until("provider.log", "turn", 1);
    // The core's answer reached the disk: nothing is left to say.
    for _ in 0..100 {
        if place.lines("state/turns.json", "wrk_cut_1").is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    kill(host);
    let host = start(&place, "knows");
    place.until("core.log", "turns.watch", 2);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(place.lines("provider.log", ""), ["turn"]);
    assert_eq!(place.lines("core.log", "decoder.send").len(), 1);
    // No turn runs any more, so the core can tell that it was cut off and give it once more.
    let asked = place.lines("core.log", "turns.watch");
    assert!(asked[1].contains(r#""running":[]"#), "{asked:?}");
    kill(host);
}
