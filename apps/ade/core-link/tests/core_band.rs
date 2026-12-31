//! The scheduling band the resident process runs in on macOS (ADR-1170), read from the system for a
//! stand-in resident process the link started.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(target_os = "macos")]

mod programs;

use std::path::Path;
use std::process::Command;

use lervo_core_link::CoreLink;
use lervo_session_core::ports::Core;
use programs::{install, install_stand_in};
use serde_json::Map;

/// The priority the system gives process `pid` now.
fn priority(pid: &str) -> i32 {
    let read = Command::new("/bin/ps")
        .args(["-o", "pri=", "-p", pid])
        .output()
        .unwrap();
    String::from_utf8(read.stdout)
        .unwrap()
        .trim()
        .parse()
        .unwrap()
}

fn directory(name: &str) -> std::path::PathBuf {
    let directory =
        std::env::temp_dir().join(format!("lervo-core-band-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    directory
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap().trim().to_owned()
}

#[tokio::test]
async fn runs_the_resident_process_above_the_commands_it_starts() {
    let directory = directory("above");
    let program = directory.join("lervo");
    install_stand_in(&directory.join("resident"));
    // The process notes its own ID and its arguments, starts a command, and then answers.
    install(
        &program,
        &format!(
            "#!/bin/sh\necho $$ > '{0}/own'\necho \"$1\" > '{0}/argument'\nsleep 30 >/dev/null 2>&1 <&- &\necho $! > '{0}/child'\nexec '{0}/resident' current\n",
            directory.display(),
        ),
    );
    let core = CoreLink::new(program.display().to_string(), vec!["--stdio".to_owned()]).unwrap();
    core.command("workspace.list", Map::new()).await.unwrap();
    let own = read(&directory.join("own"));
    let child = read(&directory.join("child"));
    let (raised, plain) = (priority(&own), priority(&child));
    Command::new("kill").arg(&child).status().unwrap();
    assert_eq!(read(&directory.join("argument")), "--stdio");
    assert!(
        raised > plain,
        "the process runs at {raised}, its command at {plain}"
    );
}

#[tokio::test]
async fn still_says_that_a_program_on_no_path_is_missing() {
    let core = CoreLink::new("lervo-nobody-installed".to_owned(), Vec::new()).unwrap();
    let failed = core
        .command("workspace.list", Map::new())
        .await
        .unwrap_err();
    assert_eq!(failed.reason, Some("core_program_not_found"));
}
