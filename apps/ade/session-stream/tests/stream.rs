//! The stream adapter against real processes.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use std::time::Duration;

use lervo_session_stream::family::{Family, Inputs, Program};
use lervo_session_stream::{StreamCommand, StreamError, StreamProcess};

fn shell(script: &str) -> StreamCommand {
    StreamCommand {
        program: "/bin/sh".to_owned(),
        arguments: vec!["-c".to_owned(), script.to_owned()],
        environment: vec![("LERVO_STREAM_TEST".to_owned(), "set".to_owned())],
        environment_remove: Vec::new(),
        working_directory: std::env::temp_dir(),
        run: "ses_stream:1".to_owned(),
    }
}

async fn all_output(process: &mut StreamProcess) -> String {
    let mut output = Vec::new();
    while let Some(chunk) = tokio::time::timeout(Duration::from_secs(10), process.output())
        .await
        .unwrap()
        .unwrap()
    {
        output.extend(chunk);
    }
    String::from_utf8(output).unwrap()
}

#[tokio::test]
async fn echoes_structured_lines_through_stdin_and_stdout() {
    let mut process =
        StreamProcess::spawn(&shell("while read line; do printf '%s\\n' \"$line\"; done")).unwrap();
    process.input(b"{\"type\":\"user\"}\n").await.unwrap();
    process.close_input().await;
    assert_eq!(all_output(&mut process).await, "{\"type\":\"user\"}\n");
    assert!(process.wait().await.unwrap().success);
}

#[tokio::test]
async fn reports_the_exit_code_while_discarding_standard_error() {
    let script = "head -c 1000000 /dev/zero >&2; printf \"$LERVO_STREAM_TEST\"; exit 4";
    let mut process = StreamProcess::spawn(&shell(script)).unwrap();
    assert_eq!(all_output(&mut process).await, "set");
    let exit = process.wait().await.unwrap();
    assert_eq!((exit.success, exit.code), (false, Some(4)));
}

#[tokio::test]
async fn stops_a_running_process() {
    let mut process = StreamProcess::spawn(&shell("sleep 30")).unwrap();
    process.kill().await.unwrap();
    assert!(!process.wait().await.unwrap().success);
}

#[tokio::test]
async fn keeps_named_variables_of_its_own_environment_from_the_child() {
    let mut command = shell("printf \"home:${HOME:-unset}\"");
    command.environment_remove = vec!["HOME".to_owned()];
    let mut process = StreamProcess::spawn(&command).unwrap();
    assert_eq!(all_output(&mut process).await, "home:unset");
}

#[tokio::test]
async fn refuses_a_working_directory_that_is_not_a_directory() {
    // A path under a file can never be a directory, as a launch to an unstartable worktree is.
    let file = std::env::temp_dir().join(format!("lervo-stream-file-{}", std::process::id()));
    std::fs::write(&file, "").unwrap();
    let mut command = shell("pwd");
    command.working_directory = file.join("worktree");
    let refused = StreamProcess::spawn(&command);
    assert!(matches!(
        refused,
        Err(StreamError::WorkingDirectoryUnavailable(path)) if path == file.join("worktree")
    ));
    std::fs::remove_file(&file).unwrap();
}

/// Starts programs behind a provider that runs on: each argument is run by a shell of its own
/// kernel session, as a provider runs a command, and prints the number of what it leaves. One that
/// starts with `exec` runs on, and its own number is printed first.
const PROVIDER: &str = r#"
import subprocess, sys
for command in sys.argv[1:]:
    shell = subprocess.Popen(["/bin/sh", "-c", command], start_new_session=True)
    if command.startswith("exec "):
        print(shell.pid, flush=True)
    else:
        shell.wait()
print("ready", flush=True)
sys.stdin.read()
"#;

/// A program that writes over its title and its first variables, as Node does.
const RETITLED: &str = "node -e 'process.title = \"worker\"; setInterval(() => {}, 1000)'";

/// Runs `commands` one after the other behind a provider and answers it with the `count` numbers
/// they print, however slowly their programs start. No other run of the tests shares its `run`.
async fn provider_of(commands: &[String], count: usize, run: &str) -> (StreamProcess, Vec<u32>) {
    let mut command = shell("");
    command.program = "python3".to_owned();
    command.arguments = vec!["-c".to_owned(), PROVIDER.to_owned()];
    command.arguments.extend_from_slice(commands);
    command.run = format!("{run}{}", std::process::id());
    let mut process = StreamProcess::spawn(&command).unwrap();
    let mut output = String::new();
    while output.lines().count() <= count || !output.ends_with('\n') {
        let chunk = tokio::time::timeout(Duration::from_secs(20), process.output()).await;
        output.push_str(&String::from_utf8(chunk.unwrap().unwrap().unwrap()).unwrap());
    }
    let left = output.lines().filter_map(|line| line.parse().ok());
    let left = left.collect();
    // A program writes over its title only once it runs.
    tokio::time::sleep(Duration::from_millis(500)).await;
    (process, left)
}

fn runs(pid: u32) -> bool {
    let pid = nix::unistd::Pid::from_raw(i32::try_from(pid).unwrap());
    nix::sys::signal::kill(pid, None).is_ok()
}

fn kill(pid: u32) {
    let pid = nix::unistd::Pid::from_raw(i32::try_from(pid).unwrap());
    let _ = nix::sys::signal::kill(pid, nix::sys::signal::Signal::SIGKILL);
}

/// Looks until nothing more is due, as the session host does.
async fn after_command(process: &StreamProcess) -> (Family, Vec<u32>, Vec<u32>, Vec<u32>) {
    after_another(process, None).await
}

async fn after_another(
    process: &StreamProcess,
    earlier: Option<Family>,
) -> (Family, Vec<u32>, Vec<u32>, Vec<u32>) {
    let numbers = |programs: Vec<Program>| programs.into_iter().map(|program| program.pid);
    let root = process.root().unwrap();
    let (mut family, mut ended) = (earlier, Vec::new());
    let (mut outlived, mut daemons) = (Vec::new(), Vec::new());
    loop {
        let (found, answer) = Family::after_command(&root, family, &Inputs::default());
        let (left, again) = answer.unwrap();
        ended.extend(left.ended.into_iter().map(|(program, _)| program.pid));
        outlived.extend(numbers(left.outlived));
        daemons.extend(numbers(left.daemons));
        family = Some(found);
        if !again {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    (family.unwrap(), ended, outlived, daemons)
}

#[tokio::test]
async fn ends_what_a_command_left_and_keeps_what_was_meant_to_stay() {
    let quiet = ">/dev/null 2>&1 & echo $!";
    let commands = [
        format!("{RETITLED} {quiet}"),
        format!("python3 -c 'import time; time.sleep(60)' {quiet}"),
        format!("nohup python3 -c 'import time; time.sleep(60)' {quiet}"),
        format!("python3 -c 'import os, time; os.setsid(); time.sleep(60)' {quiet}"),
        format!("LERVO_BACKGROUND=1 python3 -c 'import time; time.sleep(60)' {quiet}"),
    ];
    let (mut process, left) = provider_of(&commands, 5, "ses_left:1").await;
    let (mut other, theirs) = provider_of(&commands[..2], 2, "ses_left:2").await;
    assert_eq!((left.len(), theirs.len()), (5, 2));
    let (family, ended, outlived, daemons) = after_command(&process).await;
    let kept: Vec<bool> = left.iter().map(|pid| runs(*pid)).collect();
    let others: Vec<bool> = theirs.iter().map(|pid| runs(*pid)).collect();
    drop(family);
    let provider = runs(process.id().unwrap());
    for pid in left.iter().chain(&theirs) {
        kill(*pid);
    }
    process.kill().await.unwrap();
    other.kill().await.unwrap();
    // The worker that hid behind a new title and the plain program are gone.
    assert_eq!(kept, [false, false, true, true, true]);
    assert_eq!(others, [true, true], "another session's programs run on");
    assert!(provider, "the provider runs on");
    assert_eq!((ended, outlived), (left[..2].to_vec(), vec![left[2]]));
    assert_eq!(daemons, vec![left[3]]);
}

/// A command that runs on and whose launcher, in a kernel session of its own, started a server and
/// ended.
const SERVED: &str = r#"exec python3 -c '
import subprocess, time
server = "python3 -c \"import time; time.sleep(60)\" >/dev/null 2>&1 & echo $!"
subprocess.run(["/bin/sh", "-c", server], start_new_session=True)
time.sleep(60)
'"#;

#[tokio::test]
async fn keeps_a_running_commands_server_until_that_command_ends() {
    let commands = [SERVED.to_owned(), "true".to_owned()];
    let (mut process, left) = provider_of(&commands, 2, "ses_served:1").await;
    let [command, server] = left[..] else {
        panic!("{left:?}");
    };
    let (family, ..) = after_command(&process).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let during = (runs(command), runs(server));
    kill(command);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (_, ended, ..) = after_another(&process, Some(family)).await;
    let after = runs(server);
    kill(server);
    process.kill().await.unwrap();
    assert_eq!(during, (true, true), "another command's end leaves it");
    assert_eq!(
        (ended, after),
        (vec![server], false),
        "its own command's end ends it"
    );
}

/// A command that runs on and holds programs it started without the conversation's variables, as a
/// script does that gives what it runs an environment of its own: a plain one, one that takes no
/// SIGHUP, and one that leads a kernel session of its own.
const CLEANED: &str = r#"exec python3 -c '
import os, subprocess, time
wait = "import os, signal, time; {}; print(os.getpid(), flush=True); time.sleep(60)"
for first in ["pass", "signal.signal(signal.SIGHUP, signal.SIG_IGN)", "os.setsid()"]:
    subprocess.Popen(["python3", "-c", wait.format(first)], env={"PATH": os.environ["PATH"]})
    time.sleep(0.5)
time.sleep(60)
'"#;

#[tokio::test]
async fn ends_what_a_command_left_without_the_conversations_variables() {
    let commands = [CLEANED.to_owned()];
    let (mut process, left) = provider_of(&commands, 4, "ses_cleaned:1").await;
    let (mut other, theirs) = provider_of(&commands, 4, "ses_cleaned:2").await;
    assert_eq!((left.len(), theirs.len()), (4, 4));
    // The look at a quiet moment, while the command runs.
    let noted = Family::during_command(&process.root().unwrap(), None, &Inputs::default());
    kill(left[0]);
    kill(theirs[0]);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (_, ended, outlived, daemons) = after_another(&process, Some(noted)).await;
    let kept: Vec<bool> = left[1..].iter().map(|pid| runs(*pid)).collect();
    let others: Vec<bool> = theirs[1..].iter().map(|pid| runs(*pid)).collect();
    for pid in left[1..].iter().chain(&theirs[1..]) {
        kill(*pid);
    }
    process.kill().await.unwrap();
    other.kill().await.unwrap();
    assert_eq!(kept, [false, true, true]);
    assert_eq!(others, [true; 3], "another session's programs run on");
    assert_eq!(
        (ended, outlived, daemons),
        (vec![left[1]], vec![left[2]], vec![left[3]])
    );
}

/// A command that starts a program of Lervo's own in a kernel session of its own. That one starts
/// a program with a clean environment and one of the system's, whose environment nobody can read.
/// The numbers of the three are printed in this order.
const LERVOS_OWN: &str = r#"exec python3 -c '
import os, subprocess, time
runner = """
import os, subprocess, time
print(os.getpid(), flush=True)
clean = {"PATH": os.environ["PATH"]}
waits = ["python3", "-c", "import time; time.sleep(60)"]
print(subprocess.Popen(waits, env=clean).pid, flush=True)
print(subprocess.Popen(["/bin/sleep", "60"]).pid, flush=True)
time.sleep(60)
"""
marked = dict(os.environ, LERVO_BACKGROUND="1")
subprocess.Popen(["python3", "-c", runner], env=marked, start_new_session=True)
time.sleep(60)
'"#;

#[tokio::test]
async fn keeps_what_a_program_of_lervos_own_left_that_a_look_saw_during_the_command() {
    let (mut process, pids) = provider_of(&[LERVOS_OWN.to_owned()], 4, "ses_lervos_own:1").await;
    let [command, runner, clean, system] = pids[..] else {
        panic!("{pids:?}");
    };
    let noted = Family::during_command(&process.root().unwrap(), None, &Inputs::default());
    kill(runner);
    kill(command);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (_, ended, outlived, daemons) = after_another(&process, Some(noted)).await;
    let kept = (runs(clean), runs(system));
    kill(clean);
    kill(system);
    process.kill().await.unwrap();
    assert_eq!(kept, (true, true));
    assert_eq!((ended, outlived, daemons), (vec![], vec![], vec![]));
}

/// A program and one it started, which takes SIGHUP as the system gives it, as Claude Code does.
/// Both numbers are printed, the starter's first.
const STARTS_ONE: &str = r#"python3 -c '
import os, signal, subprocess, time
ends = "import signal, time; signal.signal(signal.SIGHUP, signal.SIG_DFL); time.sleep(60)"
started = subprocess.Popen(["python3", "-c", ends])
os.write(3, (str(os.getpid()) + "\n" + str(started.pid) + "\n").encode())
time.sleep(60)
' >/dev/null 2>&1 &"#;

#[tokio::test]
async fn keeps_what_a_program_that_was_meant_to_stay_started_until_it_ends() {
    let commands = [format!("{{ nohup {STARTS_ONE} }} 3>&1")];
    let (mut process, left) = provider_of(&commands, 2, "ses_starter:1").await;
    let [starter, started] = left[..] else {
        panic!("{left:?}");
    };
    let (family, ended, outlived, _) = after_command(&process).await;
    let during = (runs(starter), runs(started));
    kill(starter);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (_, later, ..) = after_another(&process, Some(family)).await;
    let after = runs(started);
    kill(started);
    process.kill().await.unwrap();
    assert_eq!(during, (true, true), "the work of the starter goes on");
    assert_eq!((ended, outlived), (vec![], vec![starter]));
    assert_eq!((later, after), (vec![started], false));
}

#[tokio::test]
async fn ends_what_a_leftover_started_once_the_leftover_ended() {
    let commands = [format!("{{ {STARTS_ONE} }} 3>&1")];
    let (mut process, left) = provider_of(&commands, 2, "ses_starter:2").await;
    let (_, ended, outlived, _) = after_command(&process).await;
    let kept: Vec<bool> = left.iter().map(|pid| runs(*pid)).collect();
    for pid in &left {
        kill(*pid);
    }
    process.kill().await.unwrap();
    assert_eq!((kept, outlived), (vec![false, false], vec![]));
    assert_eq!(ended, left, "the starter first");
}

/// A tool that runs on and holds a program it started in a kernel session of its own.
const DETACHED: &str = r#"exec python3 -c '
import subprocess, time
program = ["python3", "-c", "import time; time.sleep(60)"]
print(subprocess.Popen(program, start_new_session=True).pid, flush=True)
time.sleep(60)
'"#;

#[tokio::test]
async fn ends_with_its_session_what_a_killed_tool_started_apart() {
    let (process, left) = provider_of(&[DETACHED.to_owned()], 2, "ses_detached:1").await;
    let [tool, program] = left[..] else {
        panic!("{left:?}");
    };
    let root = process.root().unwrap();
    let (family, ..) = after_command(&process).await;
    kill(tool);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (family, _, _, daemons) = after_another(&process, Some(family)).await;
    let stayed = runs(program);
    let ended = Family::find_after(&root, Some(family)).end(std::time::Instant::now());
    let after = runs(program);
    kill(program);
    assert!(ended.provider);
    assert_eq!(daemons, vec![program]);
    assert_eq!((stayed, after), (true, false));
}

#[test]
fn collects_a_child_that_ended_and_ends_one_that_does_not() {
    let child = |script: &str| {
        let mut command = std::process::Command::new("/bin/sh");
        command.args(["-c", script]).spawn().unwrap().id()
    };
    let started = std::time::Instant::now();
    let ended = child("exit 0");
    lervo_session_stream::collect(ended, Duration::from_secs(30));
    assert!(!runs(ended));
    assert!(
        started.elapsed() < Duration::from_secs(30),
        "it waits no longer than the child"
    );
    let running = child("exec sleep 600");
    lervo_session_stream::collect(running, Duration::from_millis(100));
    assert!(!runs(running));
}
