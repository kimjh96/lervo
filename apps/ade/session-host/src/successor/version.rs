//! Asks an installed session host file its version, across the boundary of the process it starts
//! (session-host protocol, "Following an installed session host").

use std::io::Read;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

/// How long the installed file has to print its version.
pub(super) const ASK_DEADLINE: Duration = Duration::from_secs(5);
/// How often a file that is asked its version is looked at until it exits.
const ASK_POLL: Duration = Duration::from_millis(20);
/// What `--version` prints before the version.
const VERSION_PREFIX: &str = "lervo-session-host ";

/// The hand-over this program writes and reads. A change that an older or a newer program could
/// not read raises it, and the two then wait for an idle moment.
const HAND_OVER_FORMAT: u32 = 1;

/// The line `--hand-over-format` prints, which a session host reads from its successor.
#[must_use]
pub fn hand_over_format_line() -> String {
    format!("{VERSION_PREFIX}hand-over-format {HAND_OVER_FORMAT}")
}

/// Whether the file at `executable` can take over inside this process. One from before that
/// refuses the argument.
pub(super) fn takes_hand_over(executable: &Path, deadline: Duration) -> bool {
    ask(executable, "--hand-over-format", deadline)
        .is_some_and(|output| output.trim() == hand_over_format_line())
}

/// The line `--version` prints for `version`, which a session host reads from its successor.
#[must_use]
pub fn version_line(version: &str) -> String {
    format!("{VERSION_PREFIX}{version}")
}

/// The version the file at `executable` prints with `--version`, or `None` when it does not print
/// one within `deadline`, which ends it.
pub(super) fn ask_version(executable: &Path, deadline: Duration) -> Option<String> {
    version_in(&ask(executable, "--version", deadline)?)
}

/// What the file at `executable` prints for `argument`, or `None` when it does not end well within
/// `deadline`, which ends it.
fn ask(executable: &Path, argument: &str, deadline: Duration) -> Option<String> {
    let mut child = std::process::Command::new(executable)
        .arg(argument)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let until = std::time::Instant::now() + deadline;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if std::time::Instant::now() < until => std::thread::sleep(ASK_POLL),
            _ => break None,
        }
    };
    if !status.is_some_and(|status| status.success()) {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    }
    let mut output = String::new();
    child.stdout.take()?.read_to_string(&mut output).ok()?;
    Some(output)
}

/// The version in what `--version` printed (`version_line`).
pub(super) fn version_in(output: &str) -> Option<String> {
    let version = output.trim().strip_prefix(VERSION_PREFIX)?;
    (!version.is_empty() && !version.contains(char::is_whitespace)).then(|| version.to_owned())
}
