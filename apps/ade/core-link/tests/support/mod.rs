//! Writing the stand-in resident process for a test without this process opening it for writing.
//!
//! Tests run on parallel threads, and a process that another thread starts holds a copy of every
//! open file of this process until it runs its own program. Linux refuses to run a file that some
//! process holds open for writing ("text file busy"). So a stand-in that this process had just
//! written could fail to start, and the link then took it for an install that cannot start. On
//! 2026-11-30 that failed `reports_a_process_the_session_host_let_go_as_released` twice in CI.
//! Child processes write the file here instead, and each has exited before the test goes on, so
//! no process holds the file open for writing when the link runs it.

// Each test file uses only some of these.
#![allow(dead_code)]

use std::path::Path;
use std::process::Command;

/// Copies the committed stand-in to `program`.
pub fn install(program: &Path) {
    let stand_in = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    run(Command::new("cp").arg(stand_in).arg(program));
}

/// Replaces what `program` holds with `text`.
pub fn write(program: &Path, text: &str) {
    run(Command::new("sh")
        .args(["-c", "printf '%s' \"$2\" > \"$1\"", "sh"])
        .arg(program)
        .arg(text));
}

/// Installs a new version over `program`, as an upgrade rewrites the file the link points to.
pub fn upgrade(program: &Path) {
    run(Command::new("sh")
        .args(["-c", "printf '# upgraded\\n' >> \"$1\"", "sh"])
        .arg(program));
}

/// Runs `command` to its end, so no process holds what it wrote open.
fn run(command: &mut Command) {
    let status = command.status();
    assert!(
        status.as_ref().is_ok_and(|status| status.success()),
        "{command:?}: {status:?}"
    );
}
