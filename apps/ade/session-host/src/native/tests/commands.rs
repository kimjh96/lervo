//! What a finished command left, while the session's turn runs on.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

#[cfg(target_os = "macos")]
use super::looked_at;
use super::{Ask, Inputs, Lines, answer, around, prepared, running, says, until, watch};
use crate::diagnostics::Diagnostics;
use crate::native::FirstInput;
use crate::native::known::Known;
use crate::session::Command;
use crate::turns::Turns;

/// How long a scene may take to come to its end. It only ends a scene that hangs: looks take longer
/// on a busy computer.
const SCENE: Duration = Duration::from_secs(30);

/// A provider in the middle of a turn: a program runs on under it, which `TOLD` says it tells of, a
/// command left a program and ended while the provider was quiet, and a third program made itself a
/// daemon. It writes the numbers of what they started to `$0` and tells that a command ended. The
/// second command starts once a look noted the first, and ends once one noted it: `$0.<number>` is
/// there then for the kernel session of that number (`tell_noted`). No wait outlasts the scene's
/// directory, so a scene that fails leaves none.
const COMMANDS: &str = r#"exec python3 -c '
import os, subprocess, sys, time
def shell(command):
    return subprocess.Popen(["/bin/sh", "-c", command], start_new_session=True)
wait = "import time; time.sleep(60)"
daemon = "import os, time; os.setsid(); time.sleep(60)"
path = sys.argv[1]
def leaves(program):
    return "python3 -c \"" + program + "\" >/dev/null 2>&1 & echo $! >>" + path
running = shell(leaves(wait) + "; wait")
print("started\nTOLD", flush=True)
while os.path.isdir(os.path.dirname(path)) and not os.path.exists("%s.%d" % (path, running.pid)):
    time.sleep(0.05)
noted = "; while [ -e " + path + " ] && [ ! -e " + path + ".$$ ]; do sleep 0.05; done"
command = shell(leaves(wait) + noted)
print("next", flush=True)
command.wait()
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
/// sessions of their own and end: one once a look noted it, and one too short to be seen, because
/// the provider says nothing that brings a look. Then a command leaves a program and ends once a
/// look noted it. The provider speaks after each start that a look is to see.
const SERVER: &str = r#"code='
import subprocess, sys
path = sys.argv[2]
noted = "; while [ -e " + path + " ] && [ ! -e " + path + ".$$ ]; do sleep 0.05; done"
def launches(until):
    program = "python3 -c \"import time; time.sleep(60)\" >/dev/null 2>&1 & echo $! >>" + path
    return subprocess.Popen(["/bin/sh", "-c", program + until], start_new_session=True)
if sys.argv[3:] == ["server"]:
    launcher = launches(noted)
    print("started", flush=True)
    launcher.wait()
    launches("").wait()
    print("next", flush=True)
    sys.stdin.read()
    sys.exit()
server = [sys.executable, "-c", sys.argv[1], sys.argv[1], path, "server"]
server = subprocess.Popen(server, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
server.stdout.readline()
print("started", flush=True)
server.stdout.readline()
command = launches(noted)
print("next", flush=True)
command.wait()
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
/// has none that the system tells of. Only then it starts three programs through launchers, which
/// end once a look saw them. No step waits for a time: a look is over once the diagnostics log
/// tells of a daemon that was started for it. The server opens nothing after it closed its input,
/// because what it opened would be its input then. It goes on at each byte of a pipe that the
/// provider holds, and ends when the provider does, so a scene that fails leaves no server.
const MET_EARLY: &str = r#"code='
import os, signal, subprocess, sys, time
path = sys.argv[2]
def told_to_go_on():
    if not os.read(int(sys.argv[4]), 1):
        sys.exit()
wait = "python3 -c \"import time; time.sleep(60)\""
if sys.argv[3:4] == ["server"]:
    print("ready", flush=True)
    told_to_go_on()
    os.close(0)
    leaves = wait + " >/dev/null 2>&1 & echo $! >>" + path + ".new; wait"
    launchers = []
    for _ in range(3):
        launcher = os.fork()
        if launcher == 0:
            os.setsid()
            os.open("/dev/null", os.O_RDONLY)
            os.execv("/bin/sh", ["/bin/sh", "-c", leaves])
        launchers.append(launcher)
    told_to_go_on()
    for launcher in launchers:
        os.kill(launcher, signal.SIGKILL)
        os.waitpid(launcher, 0)
    print("left", flush=True)
    time.sleep(60)
    sys.exit()
def read(name):
    try:
        with open(name) as file:
            return file.read()
    except FileNotFoundError:
        return ""
def looked():
    daemon = "import os, time; os.setsid(); time.sleep(60)"
    starts = "python3 -c \"" + daemon + "\" >/dev/null 2>&1 & echo $!"
    daemon = int(subprocess.check_output(["/bin/sh", "-c", starts]))
    log = os.path.join(os.path.dirname(path), "diagnostics.jsonl")
    while "\"pid\":%d," % daemon not in read(log):
        print("ran", flush=True)
        time.sleep(0.2)
    os.kill(daemon, signal.SIGKILL)
go_on, tell = os.pipe()
server = [sys.executable, "-c", sys.argv[1], sys.argv[1], path, "server", str(go_on)]
server = subprocess.Popen(server, stdout=subprocess.PIPE, pass_fds=[go_on])
os.close(go_on)
print("started", flush=True)
server.stdout.readline()
looked()
os.write(tell, b"1")
while read(path + ".new").count("\n") < 3:
    time.sleep(0.05)
looked()
os.write(tell, b"2")
server.stdout.readline()
os.rename(path + ".new", path)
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

/// A provider with a child whose input a look asks for. It says at once that a command ended, so the
/// look for what that left and the note once it is quiet come together.
#[cfg(target_os = "macos")]
const ASKED_OF: &str = r#"sleep 60 & echo $! >"$0"; echo started; echo ran; cat >/dev/null"#;

/// A session ends within its limit while `lsof` answers no look, and no other look goes first.
#[cfg(target_os = "macos")]
#[tokio::test]
async fn ends_in_time_while_nobody_answers_a_look() {
    use std::os::unix::fs::PermissionsExt;

    let directory = tempfile::tempdir().unwrap();
    let kept = directory.path().join("programs");
    let lsof = directory.path().join("lsof");
    let hangs = "#!/bin/sh\necho asked >>\"$0.asked\"\nexec sleep 60\n";
    std::fs::write(&lsof, hangs).unwrap();
    std::fs::set_permissions(&lsof, std::fs::Permissions::from_mode(0o755)).unwrap();
    let asked = || std::fs::read_to_string(directory.path().join("lsof.asked"));
    let asked = || asked().map_or(0, |asked| asked.lines().count());
    let mut launch = running(ASKED_OF, &kept);
    launch.session_id = format!("ses_unanswered-{}", std::process::id());
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let diagnostics = Diagnostics::open(directory.path().join("diagnostics.jsonl"), 65536);
    let handle = looked_at(
        directory.path(),
        &launch,
        &turns,
        diagnostics,
        Inputs::told_by(lsof),
    );
    until("a look asks", || asked() > 0).await;
    // The other look is due at the same time, and waits for this one.
    tokio::time::sleep(Duration::from_millis(300)).await;
    let before = asked();
    handle.send(Command::Stop).await;
    assert!(
        handle.ended_within(crate::stops::STOP_GRACE).await,
        "the session ends"
    );
    assert_eq!(asked(), before, "no look goes before the end");
    let child = std::fs::read_to_string(&kept).unwrap();
    assert!(
        !runs(child.trim().parse().unwrap()),
        "it ends with its session"
    );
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

/// Keeps telling the provider that writes to `kept` which kernel sessions a look noted, each by a
/// file with its number.
#[cfg(unix)]
async fn tell_noted(known: Known, kept: PathBuf) {
    loop {
        let carried = serde_json::to_value(known.carry().await).unwrap();
        for session in carried["commands"].as_object().into_iter().flatten() {
            std::fs::write(kept.with_extension(session.0), "").unwrap();
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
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
    // Tests run beside each other, also in other runs of them, and a program's session is told by
    // this name.
    launch.session_id = format!("ses_{name}-{}", std::process::id());
    let diagnostics = Diagnostics::open(log.clone(), 65536);
    let prepared = prepared(directory.path(), &launch, Lines::default(), diagnostics);
    let around = around(&turns, watch::channel(Ask::GoOn).1, Inputs::default());
    let started = prepared.actor(around, Box::new(|_, _, _| {}), FirstInput::Other);
    let (handle, known) = (started.handle, started.actor.known.clone());
    tokio::spawn(started.actor.run(started.process, started.commands));
    let telling = tokio::spawn(tell_noted(known, kept.clone()));
    let programs = || -> Vec<u32> {
        let text = std::fs::read_to_string(&kept).unwrap_or_default();
        text.lines().filter_map(|line| line.parse().ok()).collect()
    };
    let deadline = tokio::time::Instant::now() + SCENE;
    while programs().len() < 3 {
        assert!(tokio::time::Instant::now() < deadline, "the commands ran");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    until("the session is in its turn", || handle.is_occupied()).await;
    // Each program is itself by now, and nothing ends one before a command ended.
    tokio::time::sleep(Duration::from_millis(700)).await;
    let programs = programs();
    assert!(programs.iter().all(|pid| runs(*pid)));
    let sent = answer(says(&handle, "go on", turns.arrived()).await).await;
    assert!(sent.contains("session.sent"), "{sent}");
    // The look after the command ended what it left, or told of the last program that it stays.
    let named = |pid: &u32| {
        let told = format!("\"pid\":{pid},");
        std::fs::read_to_string(&log).is_ok_and(|log| log.contains(&told))
    };
    let deadline = tokio::time::Instant::now() + SCENE;
    while programs.iter().all(|pid| runs(*pid)) && !named(&programs[2]) {
        assert!(tokio::time::Instant::now() < deadline, "a look is over");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    tokio::time::sleep(Duration::from_millis(700)).await;
    // The look after a program ended names it, and the session's end waits for none that is due.
    let deadline = tokio::time::Instant::now() + SCENE;
    while !programs.iter().all(|pid| runs(*pid) || named(pid)) {
        assert!(
            tokio::time::Instant::now() < deadline,
            "what ended is named"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let still = programs.iter().map(|pid| runs(*pid)).collect();
    assert!(handle.is_occupied(), "the turn runs on");
    telling.abort();
    handle.send(Command::Stop).await;
    // It ends once the look that runs is over.
    assert!(handle.ended_within(SCENE).await, "the session ends");
    let kept_on = programs.iter().map(|pid| runs(*pid)).collect();
    let log = std::fs::read_to_string(&log).unwrap();
    Seen {
        programs,
        still,
        kept_on,
        log,
    }
}
