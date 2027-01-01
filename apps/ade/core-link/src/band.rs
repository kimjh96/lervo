//! Which scheduling band the resident process runs in. The owner's window waits on it, so on macOS
//! it starts as an application does, not as a command of a shell does (ADR-1170).

use tokio::process::Command;

/// Starts a program at an application's priority and replaces itself with it, so the process ID,
/// the pipes, the signals, and the exit status are the program's own.
#[cfg(target_os = "macos")]
const TASK_POLICY: &str = "/usr/sbin/taskpolicy";

/// The call that starts `program` in the band of what the owner waits on. A program that a spawn
/// would not find is called by its own name, so the spawn still fails for it and says why.
#[cfg(target_os = "macos")]
pub(crate) fn command(program: &str) -> Command {
    if !crate::program::startable(program) {
        return Command::new(program);
    }
    let mut command = Command::new(TASK_POLICY);
    command.arg("-a").arg(program);
    command
}

/// The call that starts `program`: elsewhere it runs as whoever starts it does.
#[cfg(not(target_os = "macos"))]
pub(crate) fn command(program: &str) -> Command {
    Command::new(program)
}
