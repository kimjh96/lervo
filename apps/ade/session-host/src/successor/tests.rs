// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::time::Instant;

use super::version::{HandOver, NoAnswer, NoVersion, ask_hand_over, ask_version, version_in};
use super::{
    Following, MOST_ASKS, SETTLED, Successor, Watching, hand_over_format_line, stamp, version_line,
};
use crate::diagnostics::Diagnostics;

const OWN: &str = "0.28.0+1111111111111111";
const OTHER: &str = "0.28.1+2222222222222222";

/// Puts a file that prints `line` with `--version` at `path`, as an install does: a new file
/// renamed over the old one.
#[cfg(unix)]
fn install(path: &Path, line: &str) {
    install_script(path, &format!("echo '{line}'"));
}

/// Puts a program that runs `script` at `path`. A shell child writes it, so this process never holds
/// it open for writing: Linux does not start a file that any process holds open so (`ETXTBSY`), and
/// a child that a test on another thread forks meanwhile holds what this process does until its
/// `exec`.
#[cfg(unix)]
fn install_script(path: &Path, script: &str) {
    let next = path.with_extension("next");
    let written = std::process::Command::new("/bin/sh")
        .args([
            "-c",
            "printf '#!/bin/sh\\n%s\\n' \"$2\" > \"$1\" && chmod 755 \"$1\"",
            "sh",
        ])
        .arg(&next)
        .arg(script)
        .status()
        .unwrap();
    assert!(written.success(), "{} was not written", next.display());
    std::fs::rename(&next, path).unwrap();
}

fn executable(directory: &tempfile::TempDir) -> PathBuf {
    directory.path().join("lervo-session-host")
}

#[cfg(unix)]
fn following(
    directory: &tempfile::TempDir,
) -> (Successor, tokio::sync::oneshot::Receiver<PathBuf>) {
    let path = executable(directory);
    install(&path, &version_line(OWN));
    Successor::settling(Following::at(path), OWN.to_owned(), Duration::ZERO)
}

#[test]
fn finds_another_file_only_once_it_has_stood_unchanged() {
    let directory = tempfile::tempdir().unwrap();
    let first = directory.path().join("first");
    let second = directory.path().join("second");
    std::fs::write(&first, "a").unwrap();
    std::fs::write(&second, "b").unwrap();
    let (first, second) = (stamp(&first), stamp(&second));
    let settled = Duration::from_secs(60);
    let start = Instant::now();
    let mut watching = Watching {
        known: first.clone(),
        other: None,
        silent: 0,
    };
    assert_eq!(
        watching.observe(first.clone(), start, settled),
        None,
        "the known file"
    );
    assert_eq!(
        watching.observe(second.clone(), start, settled),
        None,
        "first seen"
    );
    let early = start + settled - Duration::from_millis(1);
    assert_eq!(watching.observe(second.clone(), early, settled), None);
    assert_eq!(
        watching.observe(second.clone(), start + settled, settled),
        second
    );
    assert_eq!(
        watching.observe(None, start + settled, settled),
        None,
        "gone"
    );
    assert_eq!(
        watching.observe(second.clone(), start + settled * 2, settled),
        None,
        "counts again from when it came back"
    );
    let mut unstamped = Watching {
        known: None,
        other: None,
        silent: 0,
    };
    for at in [start, start + settled * 2] {
        assert_eq!(unstamped.observe(second.clone(), at, settled), None);
    }
}

#[test]
fn reads_only_the_line_version_prints() {
    assert_eq!(
        version_in(&format!("{}\n", version_line(OWN))).as_deref(),
        Some(OWN)
    );
    for output in [
        "",
        "lervo-session-host ",
        "usage: lervo-session-host",
        "lervo 0.28.0",
    ] {
        assert_eq!(version_in(output), None, "{output:?}");
    }
    assert_eq!(version_in("lervo-session-host 0.28.0 extra"), None);
}

#[cfg(unix)]
#[tokio::test]
async fn hands_over_to_an_installed_file_of_another_version_once_nothing_is_occupied() {
    let directory = tempfile::tempdir().unwrap();
    let (mut successor, mut handed) = following(&directory);
    let diagnostics = Diagnostics::disabled();
    install(&executable(&directory), &version_line(OTHER));
    successor
        .check(Instant::now(), || false, &diagnostics)
        .await;
    assert!(handed.try_recv().is_err(), "first seen, not yet settled");
    successor.check(Instant::now(), || true, &diagnostics).await;
    assert!(
        handed.try_recv().is_err(),
        "work that would be cut holds it"
    );
    successor.check(Instant::now(), || true, &diagnostics).await;
    assert!(handed.try_recv().is_err());
    successor
        .check(Instant::now(), || false, &diagnostics)
        .await;
    assert_eq!(handed.try_recv().unwrap(), executable(&directory));
}

/// The follow loop wakes for a settling file only while one settles: never once it is found,
/// which waits for the work at the interval instead, and never after the handover.
#[cfg(unix)]
#[tokio::test]
async fn wakes_for_a_file_only_while_it_settles() {
    let directory = tempfile::tempdir().unwrap();
    let path = executable(&directory);
    install(&path, &version_line(OWN));
    let (mut successor, _handed) =
        Successor::settling(Following::at(path.clone()), OWN.to_owned(), SETTLED);
    let diagnostics = Diagnostics::disabled();
    assert_eq!(successor.settles_at(), None, "nothing installed yet");
    install(&path, &version_line(OTHER));
    let seen = Instant::now();
    successor.check(seen, || true, &diagnostics).await;
    assert_eq!(successor.settles_at(), Some(seen + SETTLED));
    successor.check(seen + SETTLED, || true, &diagnostics).await;
    assert_eq!(successor.settles_at(), None, "found, held by the work");
    successor
        .check(seen + SETTLED, || false, &diagnostics)
        .await;
    assert_eq!(successor.settles_at(), None, "handed over");
}

#[cfg(unix)]
#[tokio::test]
async fn stays_when_the_installed_file_names_its_own_version_or_none() {
    let directory = tempfile::tempdir().unwrap();
    let (mut successor, mut handed) = following(&directory);
    let diagnostics = Diagnostics::disabled();
    for line in [version_line(OWN), "usage".to_owned()] {
        install(&executable(&directory), &line);
        for _ in 0..3 {
            successor
                .check(Instant::now(), || false, &diagnostics)
                .await;
        }
        assert!(handed.try_recv().is_err(), "{line}");
    }
    // A later install of another version is still followed.
    install(&executable(&directory), &version_line(OTHER));
    for _ in 0..2 {
        successor
            .check(Instant::now(), || false, &diagnostics)
            .await;
    }
    assert!(handed.try_recv().is_ok());
}

#[cfg(unix)]
#[tokio::test]
async fn settles_again_when_another_install_replaces_the_file_it_found() {
    let directory = tempfile::tempdir().unwrap();
    let path = executable(&directory);
    install(&path, &version_line(OWN));
    let settled = Duration::from_secs(60);
    let (mut successor, mut handed) =
        Successor::settling(Following::at(path.clone()), OWN.to_owned(), settled);
    let diagnostics = Diagnostics::disabled();
    let start = Instant::now();
    install(&path, &version_line(OTHER));
    successor.check(start, || true, &diagnostics).await;
    successor
        .check(start + settled, || true, &diagnostics)
        .await;
    assert!(successor.found.is_some());
    install(&path, &version_line("0.28.2+3333333333333333"));
    successor
        .check(start + settled, || false, &diagnostics)
        .await;
    assert!(handed.try_recv().is_err(), "the newer file has not settled");
    successor
        .check(start + settled * 2, || false, &diagnostics)
        .await;
    assert_eq!(handed.try_recv().unwrap(), path);
}

/// macOS holds a new file's first start while it checks the new files ahead of it, and the session
/// host stayed on the old version for good once one answer came late.
#[cfg(unix)]
#[tokio::test]
async fn asks_a_file_again_that_gave_no_answer_in_time() {
    // The file is silent at its first asks: to its version once, then to its hand-over once.
    let version = version_line(OTHER);
    let format = hand_over_format_line();
    let script = format!(
        "echo $1 >> \"$0.asked\"; n=$(grep -c . \"$0.asked\")
[ $n = 1 ] || [ $n = 3 ] && exec sleep 30
[ \"$1\" = --version ] && echo '{version}' || echo '{format}'"
    );
    let directory = tempfile::tempdir().unwrap();
    let path = executable(&directory);
    install(&path, &version_line(OWN));
    let (mut successor, _handed) =
        Successor::settling(Following::at(path.clone()), OWN.to_owned(), SETTLED);
    successor.answers_within = Duration::from_secs(2);
    let diagnostics = Diagnostics::disabled();
    install_script(&path, &script);
    let seen = Instant::now();
    successor.check(seen, || true, &diagnostics).await;
    for silent in 1..=2 {
        let asked = seen + SETTLED * silent;
        assert_eq!(successor.check(asked, || true, &diagnostics).await, None);
        assert_eq!(successor.settles_at(), Some(asked + SETTLED), "{silent}");
    }
    let last = seen + SETTLED * 3;
    let found = successor.check(last, || true, &diagnostics).await;
    assert_eq!(found, Some(path), "it takes over once it answers");
}

#[cfg(unix)]
#[tokio::test]
async fn gives_up_a_file_that_never_answers() {
    let directory = tempfile::tempdir().unwrap();
    let path = executable(&directory);
    let (mut successor, _handed) = following(&directory);
    successor.answers_within = Duration::from_millis(50);
    let diagnostics = Diagnostics::disabled();
    install_script(&path, "exec sleep 30");
    let now = Instant::now();
    successor.check(now, || true, &diagnostics).await;
    for _ in 1..MOST_ASKS {
        successor.check(now, || true, &diagnostics).await;
        assert!(successor.settles_at().is_some(), "it is asked again");
    }
    successor.check(now, || true, &diagnostics).await;
    assert_eq!(
        successor.settles_at(),
        None,
        "it was asked for the last time"
    );
}

#[cfg(unix)]
#[test]
fn ends_a_file_that_does_not_answer_in_time() {
    let directory = tempfile::tempdir().unwrap();
    let path = executable(&directory);
    install_script(&path, "sleep 30");
    let started = std::time::Instant::now();
    assert_eq!(
        ask_version(&path, Duration::from_millis(200)),
        Err(NoVersion::NoAnswer(NoAnswer::Silent))
    );
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[cfg(unix)]
mod follow;

#[cfg(unix)]
#[tokio::test]
async fn names_the_file_while_work_runs_only_when_it_can_take_over_in_place() {
    // A program from before the takeover prints its version whatever it is asked; one of another
    // format names a number this program does not write.
    let format = hand_over_format_line();
    for (answer, in_place) in [
        (format.clone(), true),
        (version_line(OTHER), false),
        (format!("{format}0"), false),
    ] {
        let directory = tempfile::tempdir().unwrap();
        let (mut successor, mut handed) = following(&directory);
        let diagnostics = Diagnostics::disabled();
        let path = executable(&directory);
        let version = version_line(OTHER);
        let script = format!("[ \"$1\" = --version ] && echo '{version}' || echo '{answer}'");
        install_script(&path, &script);
        let start = Instant::now();
        successor.check(start, || true, &diagnostics).await;
        let found = successor.check(start, || true, &diagnostics).await;
        assert_eq!(found, in_place.then_some(path), "{answer}");
        assert!(handed.try_recv().is_err(), "work still runs");
    }
}

#[cfg(unix)]
#[test]
fn tells_a_file_that_refuses_the_hand_over_from_one_that_does_not_answer() {
    let directory = tempfile::tempdir().unwrap();
    let path = executable(&directory);
    let answers = |script: &str, deadline: Duration| {
        install_script(&path, script);
        ask_hand_over(&path, deadline)
    };
    let long = Duration::from_secs(10);
    let same = format!("echo '{}'", hand_over_format_line());
    assert_eq!(answers(&same, long), HandOver::Same);
    assert_eq!(answers(&format!("{same}0"), long), HandOver::Other);
    assert_eq!(answers("exit 2", long), HandOver::None);
    let short = Duration::from_millis(200);
    assert_eq!(answers("exec sleep 30", short), HandOver::Unanswered);
}

#[cfg(unix)]
#[tokio::test]
async fn records_why_an_installed_file_names_no_version() {
    let directory = tempfile::tempdir().unwrap();
    let path = executable(&directory);
    let log = directory.path().join("diagnostics.log");
    let diagnostics = Diagnostics::open(log.clone(), 64 * 1024);
    let (mut successor, _handed) = following(&directory);
    let mut now = Instant::now();
    let mut expected = Vec::new();
    for (script, reason) in [
        (None, "not_started"),
        (Some("exit 2"), "refused"),
        (Some("echo hello"), "other"),
    ] {
        match script {
            Some(script) => install_script(&path, script),
            // A new file nobody may run, which no system starts.
            None => {
                let _ = std::fs::remove_file(&path);
                std::fs::write(&path, "plain").unwrap();
            }
        }
        successor.check(now, || true, &diagnostics).await;
        now += SETTLED * 2;
        successor.check(now, || true, &diagnostics).await;
        expected.push(reason);
        let reasons = || {
            std::fs::read_to_string(&log)
                .unwrap_or_default()
                .lines()
                .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
                .filter(|entry| entry["event"] == "host.successor_unknown")
                .map(|entry| entry["reason"].as_str().unwrap_or_default().to_owned())
                .collect::<Vec<_>>()
        };
        // The log is written on its own thread.
        let until = std::time::Instant::now() + Duration::from_secs(5);
        while reasons().len() < expected.len() && std::time::Instant::now() < until {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(reasons(), expected);
    }
    // A question about the hand-over keeps the two apart as well.
    std::fs::remove_file(&path).unwrap();
    let deadline = Duration::from_secs(5);
    assert_eq!(ask_hand_over(&path, deadline), HandOver::NotStarted);
}
