//! The stream adapter against real processes.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use std::time::Duration;

use lervo_session_stream::{StreamCommand, StreamError, StreamProcess};

fn shell(script: &str) -> StreamCommand {
    StreamCommand {
        program: "/bin/sh".to_owned(),
        arguments: vec!["-c".to_owned(), script.to_owned()],
        environment: vec![("LERVO_STREAM_TEST".to_owned(), "set".to_owned())],
        environment_remove: Vec::new(),
        working_directory: std::env::temp_dir(),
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
