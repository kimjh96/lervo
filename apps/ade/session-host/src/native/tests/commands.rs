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
    let seen = after_a_command(told, &COMMANDS.replace("TOLD", told)).await;
    kill("-9", seen.programs[2]);
    assert_eq!(seen.still, [true, false, true]);
    assert!(!seen.kept_on[0], "what ran on ends with its session");
    assert!(seen.log.contains("session.programs_ended"), "{}", seen.log);
    assert!(seen.log.contains("\"reason\":\"daemon\""), "{}", seen.log);
}

/// A provider with a tool server, which starts two programs through launchers that lead kernel
/// sessions of their own and end: one while the provider is quiet, and one too short to be seen.
/// Then a command leaves a program and ends.
const SERVER: &str = r#"code='
import subprocess, sys
def launches(path, seconds):
    program = "python3 -c \"import time; time.sleep(60)\" >/dev/null 2>&1 & echo $! >>" + path
    launcher = ["/bin/sh", "-c", program + "; sleep " + seconds]
    subprocess.Popen(launcher, start_new_session=True).wait()
path = sys.argv[2]
if sys.argv[3:] == ["server"]:
    launches(path, "1.5")
    launches(path, "0")
    print("next", flush=True)
    sys.stdin.read()
    sys.exit()
server = [sys.executable, "-c", sys.argv[1], sys.argv[1], path, "server"]
server = subprocess.Popen(server, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
print("started", flush=True)
server.stdout.readline()
print("next", flush=True)
launches(path, "1.5")
sys.stdin.readline()
print("ran", flush=True)
sys.stdin.read()
'
exec python3 -c "$code" "$code" "$0""#;

/// What a tool server that still runs started stays, whether or not a look saw its launcher, and
/// what a finished command left beside it ends.
#[cfg(unix)]
#[tokio::test]
async fn keeps_what_a_running_tool_server_started() {
    let seen = after_a_command("server", SERVER).await;
    assert_eq!(seen.still, [true, true, false], "{}", seen.log);
    assert_eq!(seen.kept_on, [false; 3], "they end with their session");
    names_what_became_of_them(&seen);
}

/// The same behind a wrapper that stays, as a version manager's does: the wrapper is not taken for a
/// command that runs, nor the provider for a tool server.
#[cfg(unix)]
#[tokio::test]
async fn keeps_and_ends_the_same_behind_a_wrapper_that_stays() {
    let wrapped = SERVER.replace("exec python3", "python3") + "; exit $?";
    let seen = after_a_command("wrapped", &wrapped).await;
    assert_eq!(seen.still, [true, true, false], "{}", seen.log);
    assert_eq!(seen.kept_on, [false; 3], "they end with their session");
    names_what_became_of_them(&seen);
}

/// Behind a wrapper that stays, a provider whose input the system tells nothing of cannot be told
/// from a tool server. What its command left stays, and the log says that this is why, not that a
/// starter runs. It reads the wrapper's input under another number, so its own is closed.
#[cfg(unix)]
#[tokio::test]
async fn says_that_nobody_tells_the_provider_from_what_it_started() {
    let untold = COMMANDS
        .replace("TOLD", "untold")
        .replace("exec python3", "python3")
        .replace("import subprocess", "import os, subprocess")
        .replace("sys.stdin", "host")
        .replace("path = sys", "host = os.fdopen(3)\npath = sys")
        + " 3<&0 0<&-; exit $?";
    let seen = after_a_command("untold", &untold).await;
    kill("-9", seen.programs[2]);
    assert_eq!(seen.still, [true; 3], "{}", seen.log);
    assert_eq!(seen.kept_on[..2], [false; 2], "they end with their session");
    let stayed = seen.entry("session.program_stayed", 1);
    assert_eq!(stayed["reason"], "provider_unknown", "{}", seen.log);
    assert!(stayed["command"].is_u64());
}

/// A provider with a tool server that reads the provider's own input until a look met it, and then
/// has none that the system tells of. Only then it starts three programs through launchers.
const MET_EARLY: &str = r#"code='
import os, subprocess, sys, time
path = sys.argv[2]
if sys.argv[3:] == ["server"]:
    time.sleep(1.5)
    os.close(0)
    print("next", flush=True)
    program = "python3 -c \"import time; time.sleep(60)\" >/dev/null 2>&1 & echo $! >>" + path
    launcher = ["/bin/sh", "-c", program + "; sleep 1.5"]
    for _ in range(3):
        subprocess.Popen(launcher, start_new_session=True, stdin=subprocess.DEVNULL).wait()
    time.sleep(60)
    sys.exit()
server = [sys.executable, "-c", sys.argv[1], sys.argv[1], path, "server"]
server = subprocess.Popen(server, stdout=subprocess.PIPE)
print("started", flush=True)
server.stdout.readline()
print("next", flush=True)
sys.stdin.readline()
print("ran", flush=True)
sys.stdin.read()
'
exec python3 -c "$code" "$code" "$0""#;

/// What a running tool server started stays when a look once met the server with the provider's
/// input and nobody tells what it reads since.
#[cfg(unix)]
#[tokio::test]
async fn keeps_what_a_server_started_that_a_look_met_with_the_providers_input() {
    let seen = after_a_command("met-early", MET_EARLY).await;
    assert_eq!(seen.still, [true; 3], "{}", seen.log);
    assert_eq!(seen.kept_on, [false; 3], "they end with their session");
    let stayed = seen.entry("session.program_stayed", 0);
    assert_eq!(stayed["reason"], "provider_unknown", "{}", seen.log);
}

#[cfg(unix)]
fn names_what_became_of_them(seen: &Seen) {
    // The log names the one that ended with its command, the one whose server runs, and the one
    // whose launcher no look saw.
    let ended = seen.entry("session.program_ended", 2);
    assert_eq!(ended["reason"], "command_ended");
    assert!(ended["command"].is_u64() && ended["program"].is_string());
    let served = seen.entry("session.program_stayed", 0);
    assert_eq!(served["reason"], "starter_runs");
    assert!(served["command"].is_u64());
    let stayed = seen.entry("session.program_stayed", 1);
    assert_eq!(stayed["reason"], "command_unknown");
    assert_eq!(stayed["program"], ended["program"]);
}

/// What became of the three programs a provider's commands started.
#[cfg(unix)]
struct Seen {
    programs: Vec<u32>,
    /// Which ran on after a command ended, while the turn did.
    still: Vec<bool>,
    /// Which ran on after the session ended.
    kept_on: Vec<bool>,
    log: String,
}

#[cfg(unix)]
impl Seen {
    /// The diagnostics entry `event` about the program that started as number `which`.
    fn entry(&self, event: &str, which: usize) -> serde_json::Value {
        let about = |entry: &serde_json::Value| {
            entry["event"] == event && entry["pid"] == self.programs[which]
        };
        let mut entries = self
            .log
            .lines()
            .map(|line| serde_json::from_str(line).unwrap());
        entries.find(about).unwrap()
    }
}

/// Runs the provider `script` in the session `name` until it started three programs, tells it to say
/// that a command ended, and ends its session.
#[cfg(unix)]
async fn after_a_command(name: &str, script: &str) -> Seen {
    let directory = tempfile::tempdir().unwrap();
    let kept = directory.path().join("programs");
    let log = directory.path().join("diagnostics.jsonl");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let mut launch = running(script, &kept);
    // Tests run beside each other, and a program's session is told by this name.
    launch.session_id = format!("ses_{name}");
    let handle = recorded(
        directory.path(),
        &launch,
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
    while programs.iter().all(|pid| runs(*pid)) && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tokio::time::sleep(Duration::from_millis(700)).await;
    let still = programs.iter().map(|pid| runs(*pid)).collect();
    assert!(handle.is_occupied(), "the turn runs on");
    handle.send(Command::Stop).await;
    assert!(handle.ended_within(STEP).await, "the session ends");
    let kept_on = programs.iter().map(|pid| runs(*pid)).collect();
    let log = std::fs::read_to_string(&log).unwrap();
    Seen {
        programs,
        still,
        kept_on,
        log,
    }
}
