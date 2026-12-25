//! Collects a child the last program of this same process left, so that no ended child stays in the
//! system's table.

use std::time::Duration;

/// Waits for the child `pid` to end by itself, at most `grace`, then ends it. A number that is no
/// child of this process is left alone. Blocking.
#[cfg(unix)]
pub fn collect(pid: u32, grace: Duration) {
    use nix::sys::signal::{Signal, kill};
    use nix::sys::wait::{WaitPidFlag, WaitStatus, waitpid};
    use nix::unistd::Pid;

    /// How often a child that still runs is looked at.
    const POLL: Duration = Duration::from_millis(50);

    let Ok(pid) = i32::try_from(pid).map(Pid::from_raw) else {
        return;
    };
    let until = std::time::Instant::now() + grace;
    while let Ok(WaitStatus::StillAlive) = waitpid(pid, Some(WaitPidFlag::WNOHANG)) {
        if std::time::Instant::now() >= until {
            // Still an uncollected child, so the number names no other program.
            let _ = kill(pid, Signal::SIGKILL);
            let _ = waitpid(pid, None);
            return;
        }
        std::thread::sleep(POLL);
    }
}

/// Only Unix replaces a program inside its process, so there is never such a child.
#[cfg(not(unix))]
pub fn collect(_pid: u32, _grace: Duration) {}
