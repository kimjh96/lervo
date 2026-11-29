//! Whether another process already runs a provider session (ADE sessions, "One process per
//! session"). The registry knows only this session host's processes. A second session host, such
//! as one started with another state directory, or a terminal running `claude --resume`, can hold
//! the same provider session. Starting it again then runs two processes on one session, and the
//! new one's SessionStart settles the turn the first is still running. So before it starts a
//! session, the session host reads the process table and refuses when a process of the same
//! program already names the session.

use std::path::Path;
use std::process::{Command, Stdio};

/// The process that runs `program` with `session` as one of its arguments, other than this one,
/// or `None` when there is none or the process table cannot be read, so a start is never refused
/// for a reason the session host cannot show.
pub(crate) fn holder(program: &str, session: &str) -> Option<u32> {
    if session.is_empty() {
        return None;
    }
    let output = Command::new("/bin/ps")
        .args(["-axww", "-o", "pid=,args="])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    find_holder(
        &String::from_utf8_lossy(&output.stdout),
        program,
        session,
        std::process::id(),
    )
}

/// The first line of `ps -o pid=,args=` output whose program has `program`'s file name and whose
/// arguments include `session` as a whole argument.
fn find_holder(table: &str, program: &str, session: &str, own: u32) -> Option<u32> {
    let name = Path::new(program).file_name()?;
    table.lines().find_map(|line| {
        let mut fields = line.split_whitespace();
        let pid: u32 = fields.next()?.parse().ok()?;
        let runs = Path::new(fields.next()?).file_name()? == name;
        (pid != own && runs && fields.any(|argument| argument == session)).then_some(pid)
    })
}

#[cfg(test)]
mod tests {
    use super::{find_holder, holder};

    const SESSION: &str = "bb44f530-c6f2-44bb-94c6-62faae98cce9";

    #[test]
    fn finds_the_process_that_runs_the_session() {
        let table = format!(
            "  101 /bin/zsh -l\n60414 /opt/homebrew/bin/claude --print --resume {SESSION} --verbose\n"
        );
        assert_eq!(
            find_holder(&table, "/usr/local/bin/claude", SESSION, 1),
            Some(60414)
        );
    }

    #[test]
    fn ignores_other_programs_other_sessions_and_itself() {
        let table = format!(
            "  7 /usr/bin/grep {SESSION}\n  8 /opt/homebrew/bin/claude --resume other-session\n  9 claude --resume {SESSION}x\n"
        );
        assert_eq!(find_holder(&table, "claude", SESSION, 1), None);
        let own = format!("  5 /opt/homebrew/bin/claude --resume {SESSION}\n");
        assert_eq!(find_holder(&own, "claude", SESSION, 5), None);
        assert_eq!(find_holder(&own, "claude", "", 1), None);
    }

    #[cfg(unix)]
    #[test]
    fn reads_the_live_process_table() {
        let session = format!("probe-{}", std::process::id());
        let mut child = std::process::Command::new("/bin/sh")
            .args(["-c", "sleep 30; :", &session])
            .spawn()
            .unwrap_or_else(|error| panic!("{error}"));
        let found = (0..50).find_map(|_| {
            std::thread::sleep(std::time::Duration::from_millis(20));
            holder("/bin/sh", &session)
        });
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(found, Some(child.id()));
        assert_eq!(holder("/bin/sh", "no-such-session"), None);
    }
}
