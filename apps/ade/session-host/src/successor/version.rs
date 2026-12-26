//! Asks an installed session host file its version and the hand-over it reads, across the boundary
//! of the process it starts (session-host protocol, "Following an installed session host").

use std::io::Read;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

/// How long the installed file has for each answer before it is ended.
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

/// What a file says about the hand-over it reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum HandOver {
    /// The one this program writes, so it can take over inside this process.
    Same,
    /// Another one.
    Other,
    /// None: it is from before takeovers in place and refuses the question.
    None,
    /// The system did not start it, so nobody knows.
    NotStarted,
    /// It did not answer, so nobody knows.
    Unanswered,
}

impl HandOver {
    /// The code the diagnostics log names it by.
    pub(super) fn code(self) -> &'static str {
        match self {
            Self::Same => "same",
            Self::Other => "other",
            Self::None => "none",
            Self::NotStarted => "not_started",
            Self::Unanswered => "unanswered",
        }
    }
}

/// Which hand-over the file at `executable` reads.
pub(super) fn ask_hand_over(executable: &Path, deadline: Duration) -> HandOver {
    match ask(executable, "--hand-over-format", deadline) {
        Ok(output) if output.trim() == hand_over_format_line() => HandOver::Same,
        Ok(_) => HandOver::Other,
        Err(NoAnswer::Refused) => HandOver::None,
        Err(NoAnswer::NotStarted) => HandOver::NotStarted,
        Err(NoAnswer::Silent) => HandOver::Unanswered,
    }
}

/// The line `--version` prints for `version`, which a session host reads from its successor.
#[must_use]
pub fn version_line(version: &str) -> String {
    format!("{VERSION_PREFIX}{version}")
}

/// Why a file names no version.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum NoVersion {
    /// It gave no answer.
    NoAnswer(NoAnswer),
    /// It printed something else.
    Other,
}

impl NoVersion {
    /// The code the diagnostics log names it by.
    pub(super) fn code(self) -> &'static str {
        match self {
            Self::NoAnswer(NoAnswer::NotStarted) => "not_started",
            Self::NoAnswer(NoAnswer::Refused) => "refused",
            Self::NoAnswer(NoAnswer::Silent) => "unanswered",
            Self::Other => "other",
        }
    }
}

/// The version the file at `executable` prints with `--version` within `deadline`, which ends it.
pub(super) fn ask_version(executable: &Path, deadline: Duration) -> Result<String, NoVersion> {
    let output = ask(executable, "--version", deadline).map_err(NoVersion::NoAnswer)?;
    version_in(&output).ok_or(NoVersion::Other)
}

/// Why a file gave no answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum NoAnswer {
    /// The system did not start it.
    NotStarted,
    /// It ended with a failure, as a program does that does not know the argument.
    Refused,
    /// It did not end in time, or could not be read.
    Silent,
}

/// What the file at `executable` prints for `argument` when it ends well within `deadline`, which
/// ends it.
fn ask(executable: &Path, argument: &str, deadline: Duration) -> Result<String, NoAnswer> {
    let mut child = std::process::Command::new(executable)
        .arg(argument)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| NoAnswer::NotStarted)?;
    let until = std::time::Instant::now() + deadline;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return Err(NoAnswer::Refused),
            Ok(None) if std::time::Instant::now() < until => std::thread::sleep(ASK_POLL),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(NoAnswer::Silent);
            }
        }
    }
    let mut output = String::new();
    let mut printed = child.stdout.take().ok_or(NoAnswer::Silent)?;
    match printed.read_to_string(&mut output) {
        Ok(_) => Ok(output),
        Err(_) => Err(NoAnswer::Silent),
    }
}

/// The version in what `--version` printed (`version_line`).
pub(super) fn version_in(output: &str) -> Option<String> {
    let version = output.trim().strip_prefix(VERSION_PREFIX)?;
    (!version.is_empty() && !version.contains(char::is_whitespace)).then(|| version.to_owned())
}
