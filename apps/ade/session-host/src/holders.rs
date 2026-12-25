//! Whether another process already runs a provider session (ADE sessions, "One process per
//! session"). The registry knows only this session host's processes. A second session host, such
//! as one started with another state directory, or a terminal running `claude --resume`, can hold
//! the same provider session. Starting it again then runs two processes on one session, and the
//! new one's SessionStart settles the turn the first is still running. So before it starts a
//! session, the session host reads the process table and refuses when a process of the same
//! program already names the session. Its own children are left out, and a holder gets a short
//! while to end, so a session this host just stopped, as on a reopen or a mode change, or one a
//! replaced session host is still ending, never reads as held elsewhere.

use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// How long a holder may take to end before the start is refused: the session host's own 8 s
/// stop grace, so a provider a replaced session host is still ending can finish.
const HOLDER_GRACE: Duration = Duration::from_secs(8);
/// How often the process table is read again while a holder ends.
const HOLDER_POLL: Duration = Duration::from_millis(250);

/// The process table could not be read, so whether a session runs is unknown.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct TableUnread;

/// The process that still runs `program` on `session` after `HOLDER_GRACE`, if any. The wait and
/// the reads run off the async workers.
pub(crate) async fn lasting_holder(
    program: &str,
    session: &str,
) -> Result<Option<u32>, TableUnread> {
    let (program, session) = (program.to_owned(), session.to_owned());
    tokio::task::spawn_blocking(move || wait_for_holder(&program, &session))
        .await
        .unwrap_or(Err(TableUnread))
}

fn wait_for_holder(program: &str, session: &str) -> Result<Option<u32>, TableUnread> {
    let deadline = Instant::now() + HOLDER_GRACE;
    loop {
        let found = holder(program, session)?;
        if found.is_none() || Instant::now() >= deadline {
            return Ok(found);
        }
        std::thread::sleep(HOLDER_POLL);
    }
}

/// The process that runs `program` with `session` as one of its arguments, other than this one
/// and its children, or `None` when there is none.
fn holder(program: &str, session: &str) -> Result<Option<u32>, TableUnread> {
    if session.is_empty() {
        return Ok(None);
    }
    let output = Command::new("/bin/ps")
        .args(["-axww", "-o", "pid=,ppid=,args="])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| TableUnread)?;
    let table = String::from_utf8_lossy(&output.stdout);
    let own = std::process::id();
    if !output.status.success() || !lists(&table, own) {
        return Err(TableUnread);
    }
    Ok(find_holder(&table, program, session, own))
}

/// Whether the table lists `own`, as a whole one does.
fn lists(table: &str, own: u32) -> bool {
    table
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .any(|pid| pid.parse() == Ok(own))
}

/// The first line of `ps -o pid=,ppid=,args=` output, other than `own` and its children, whose
/// program has `program`'s file name and whose arguments include `session` as a whole argument.
fn find_holder(table: &str, program: &str, session: &str, own: u32) -> Option<u32> {
    let name = Path::new(program).file_name()?;
    table.lines().find_map(|line| {
        let mut fields = line.split_whitespace();
        let pid: u32 = fields.next()?.parse().ok()?;
        let parent: u32 = fields.next()?.parse().ok()?;
        let runs = Path::new(fields.next()?).file_name()? == name;
        let foreign = pid != own && parent != own;
        (foreign && runs && fields.any(|argument| argument == session)).then_some(pid)
    })
}

#[cfg(test)]
mod tests {
    use super::{find_holder, holder, lists, wait_for_holder};

    const SESSION: &str = "bb44f530-c6f2-44bb-94c6-62faae98cce9";

    #[test]
    fn finds_the_process_that_runs_the_session() {
        let table = format!(
            "  101 1 /bin/zsh -l\n60414 1 /opt/homebrew/bin/claude --print --resume {SESSION} --verbose\n"
        );
        assert_eq!(
            find_holder(&table, "/usr/local/bin/claude", SESSION, 2),
            Some(60414)
        );
    }

    #[test]
    fn ignores_other_programs_other_sessions_and_itself() {
        let table = format!(
            "  7 1 /usr/bin/grep {SESSION}\n  8 1 /opt/homebrew/bin/claude --resume other-session\n  9 1 claude --resume {SESSION}x\n"
        );
        assert_eq!(find_holder(&table, "claude", SESSION, 2), None);
        let own = format!("  5 1 /opt/homebrew/bin/claude --resume {SESSION}\n");
        assert_eq!(find_holder(&own, "claude", SESSION, 5), None);
        assert_eq!(find_holder(&own, "claude", "", 2), None);
        // A provider this session host started, still ending after a stop, is its own.
        let child = format!("  6 5 /opt/homebrew/bin/claude --resume {SESSION}\n");
        assert_eq!(find_holder(&child, "claude", SESSION, 5), None);
        assert_eq!(find_holder(&child, "claude", SESSION, 4), Some(6));
    }

    #[test]
    fn a_table_without_this_process_is_not_whole() {
        assert!(lists(
            "  101 1 /bin/zsh -l\n    5 1 lervo-session-host serve\n",
            5
        ));
        assert!(!lists("  101 5 /bin/zsh -l 5\n", 5));
        assert!(!lists("", 5));
    }

    /// A shell that runs another shell on `session` for `seconds`: the inner one is not this
    /// process's child, as a provider of another session host is not.
    #[cfg(unix)]
    fn foreign_holder(session: &str, seconds: u32) -> std::process::Child {
        std::process::Command::new("/bin/sh")
            .args([
                "-c",
                &format!("/bin/sh -c 'sleep {seconds}; :' {session}; :"),
            ])
            .spawn()
            .unwrap_or_else(|error| panic!("{error}"))
    }

    #[cfg(unix)]
    #[test]
    fn reads_the_live_process_table_and_leaves_out_its_own_children() {
        let session = format!("probe-{}", std::process::id());
        let mut own = std::process::Command::new("/bin/sh")
            .args(["-c", "sleep 30; :", &session])
            .spawn()
            .unwrap_or_else(|error| panic!("{error}"));
        let mut outer = foreign_holder(&session, 30);
        let found = (0..50).find_map(|_| {
            std::thread::sleep(std::time::Duration::from_millis(20));
            holder("/bin/sh", &session).ok().flatten()
        });
        for child in [&mut own, &mut outer] {
            let _ = child.kill();
            let _ = child.wait();
        }
        let found = found.unwrap_or_else(|| panic!("no foreign holder found"));
        assert_ne!(found, own.id());
        assert_ne!(found, outer.id());
        assert_eq!(holder("/bin/sh", "no-such-session"), Ok(None));
    }

    #[cfg(unix)]
    #[test]
    fn a_holder_that_ends_within_the_grace_holds_nothing() {
        let session = format!("ending-{}", std::process::id());
        let mut outer = foreign_holder(&session, 1);
        std::thread::sleep(std::time::Duration::from_millis(200));
        assert_eq!(wait_for_holder("/bin/sh", &session), Ok(None));
        let _ = outer.wait();
    }
}
