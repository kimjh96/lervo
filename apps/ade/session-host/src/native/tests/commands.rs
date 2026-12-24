//! What a finished command left, while the session's turn runs on.

use std::sync::Arc;
use std::time::Duration;

use super::{Lines, STEP, answer, recorded, running, says, until};
use crate::diagnostics::Diagnostics;
use crate::native::FirstInput;
use crate::session::Command;
use crate::turns::Turns;

/// A provider in the middle of a turn: a program runs on under it, which `TOLD` says it tells of, a
/// command left a program and ended while the provider was quiet, and a third program made itself a
/// daemon. It writes the numbers of what they started to `$0` and tells that a command ended.
const COMMANDS: &str = r#"exec python3 -c '
import subprocess, sys, time
def shell(command):
    return subprocess.Popen(["/bin/sh", "-c", command], start_new_session=True)
wait = "import time; time.sleep(60)"
daemon = "import os, time; os.setsid(); time.sleep(60)"
path = sys.argv[1]
def leaves(program):
    return "python3 -c \"" + program + "\" >/dev/null 2>&1 & echo $! >>" + path
running = shell(leaves(wait) + "; wait")
print("started\nTOLD", flush=True)
# The look that told background work brings is over before the next command starts.
time.sleep(1.5)
print("next", flush=True)
shell(leaves(wait) + "; sleep 1.5").wait()
shell(leaves(daemon)).wait()
sys.stdin.readline()
print("ran", flush=True)
sys.stdin.read()
' "$0""#;

#[cfg(unix)]
fn runs(pid: u32) -> bool {
    kill("-0", pid)
}

/// Sends `signal` to `pid`, and answers whether it was there.
#[cfg(unix)]
fn kill(signal: &str, pid: u32) -> bool {
    let mut kill = std::process::Command::new("/bin/kill");
    kill.args([signal, &pid.to_string()]);
    kill.output().unwrap().status.success()
}

/// What a finished command left ends while its provider holds background work.
#[cfg(unix)]
#[tokio::test]
async fn ends_what_a_finished_command_left_beside_background_work() {
    ends_what_a_finished_command_left("holds").await;
}

/// It ends too while the provider keeps a helper running that it never tells of. Claude Code keeps
/// a `git` like that for minutes, and the workers of a killed test run stayed beside it.
#[cfg(unix)]
#[tokio::test]
async fn ends_what_a_finished_command_left_beside_a_helper_nobody_told_of() {
    ends_what_a_finished_command_left("nothing").await;
}

/// What a finished command left ends while the turn runs on, and what still runs under the
/// provider or made itself a daemon stays; the diagnostics log says so (session-host protocol,
/// "The diagnostics log"). The provider says `told` of the program that runs on.
#[cfg(unix)]
async fn ends_what_a_finished_command_left(told: &str) {
    let directory = tempfile::tempdir().unwrap();
    let kept = directory.path().join("programs");
    let log = directory.path().join("diagnostics.jsonl");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let handle = recorded(
        directory.path(),
        &running(&COMMANDS.replace("TOLD", told), &kept),
        Lines::default(),
        &turns,
        FirstInput::Other,
        Diagnostics::open(log.clone(), 65536),
    );
    let programs = || -> Vec<u32> {
        let text = std::fs::read_to_string(&kept).unwrap_or_default();
        text.lines().filter_map(|line| line.parse().ok()).collect()
    };
    until("the commands ran", || programs().len() == 3).await;
    until("the session is in its turn", || handle.is_occupied()).await;
    // Each program is itself by now, and nothing ends one before a command ended.
    tokio::time::sleep(Duration::from_millis(700)).await;
    let programs = programs();
    assert!(programs.iter().all(|pid| runs(*pid)));
    let sent = answer(says(&handle, "go on", turns.arrived()).await).await;
    assert!(sent.contains("session.sent"), "{sent}");
    let deadline = tokio::time::Instant::now() + STEP;
    while runs(programs[1]) && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tokio::time::sleep(Duration::from_millis(700)).await;
    let still: Vec<bool> = programs.iter().map(|pid| runs(*pid)).collect();
    let occupied = handle.is_occupied();
    handle.send(Command::Stop).await;
    let ended = handle.ended_within(STEP).await;
    let kept_on = runs(programs[0]);
    kill("-9", programs[2]);
    assert_eq!(still, [true, false, true]);
    assert!(occupied, "the turn runs on");
    assert!(ended, "the session ends");
    assert!(!kept_on, "what ran on ends with its session");
    let log = std::fs::read_to_string(&log).unwrap();
    assert!(log.contains("session.programs_ended"), "{log}");
    assert!(log.contains("\"reason\":\"daemon\""), "{log}");
}
