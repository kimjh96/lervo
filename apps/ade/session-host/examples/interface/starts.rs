//! How the scripted core answers a start: it refuses each one, some after a while, so the interface
//! can turn to another view first and show the start that failed meanwhile.

use std::time::Duration;

use lervo_session_core::ports::{Failure, FailureCode};
use serde_json::Value;

use crate::core::refused;

/// How long a scripted start works before it fails: long enough to turn to another view.
pub const WORKS_FOR: Duration = Duration::from_millis(1_500);

/// How a scripted start ends.
#[derive(Clone, Copy, Debug)]
pub enum Ending {
    /// The core refuses it with this code, and nothing started.
    Refused(&'static str),
    /// The core does not answer in time, so the work may exist.
    Unanswered,
}

/// The starts that work for a while, by the words their instruction begins with.
pub const STARTS: [(&str, Ending); 4] = [
    ("Fix the login", Ending::Refused("workspace_branch_exists")),
    (
        "Open the review",
        Ending::Refused("provider_cli_unavailable"),
    ),
    ("Write the audit", Ending::Unanswered),
    ("Rewrite the release notes", Ending::Unanswered),
];

/// Answers a start with `instruction`; one the script does not name fails at once.
pub async fn start(instruction: Option<&Value>) -> Failure {
    let words = instruction.and_then(Value::as_str).unwrap_or_default();
    let scripted = STARTS.iter().find(|(begins, _)| words.starts_with(begins));
    let Some((_, ending)) = scripted else {
        return Failure::new(FailureCode::ApplicationFailed);
    };
    tokio::time::sleep(WORKS_FOR).await;
    match ending {
        Ending::Refused(code) => refused(code),
        Ending::Unanswered => Failure::new(FailureCode::ApplicationTimeout),
    }
}

#[cfg(test)]
#[path = "../../tests/unit/interface/starts.rs"]
mod tests;
