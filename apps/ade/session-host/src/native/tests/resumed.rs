//! What a session goes on from after a takeover, when the last program kept start times in the
//! host's zone.

use std::process::{Child, Command};

use lervo_session_protocol::Identifier;
use lervo_session_stream::family::{CarriedFamily, Inputs, Root};
use serde_json::json;

use super::until;
use crate::diagnostics::Diagnostics;
use crate::native::known::Known;

/// Recorded last, so the log holds all that came before it once it holds this.
const WENT_ON: &str = "test.went_on";

/// A provider that runs until the test is over, a failed one included.
struct Provider(Child);

impl Provider {
    fn start() -> Self {
        Self(Command::new("/bin/sleep").arg("60").spawn().unwrap())
    }

    /// When it started, as `ps`, given `environment`, prints it.
    fn started(&self, environment: &[(&str, &str)]) -> String {
        let mut ps = Command::new("/bin/ps");
        ps.args(["-o", "lstart=", "-p", &self.0.id().to_string()]);
        let output = ps.env("LC_ALL", "C").envs(environment.iter().copied());
        let line = String::from_utf8(output.output().unwrap().stdout).unwrap();
        line.split_whitespace().collect::<Vec<_>>().join(" ")
    }
}

impl Drop for Provider {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// What a session of `provider` leaves the next program, and the diagnostics log, once it went on
/// from a record of an earlier version in which the provider started at `started`.
async fn resumed(provider: &Provider, started: &str) -> (serde_json::Value, String) {
    let pid = provider.0.id();
    let earlier: CarriedFamily = serde_json::from_value(json!({
        "seen": { pid.to_string(): started },
        "told": {}, "stays": {}, "unsure": {}, "commands": {},
    }))
    .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let log = directory.path().join("diagnostics.jsonl");
    let diagnostics = Diagnostics::open(log.clone(), 65536);
    let known = Known::new(
        Some(Root {
            pid,
            run: format!("ses_resumed:{pid}"),
        }),
        Identifier::try_from("ses_resumed").unwrap(),
        diagnostics.clone(),
        Inputs::default(),
    );
    known.resume(None, Some(earlier));
    let left = serde_json::to_value(known.carry().await).unwrap();
    diagnostics.record(WENT_ON, &[]);
    // The log is written on its own thread.
    let written = || std::fs::read_to_string(&log).unwrap_or_default();
    until("the log is written", || written().contains(WENT_ON)).await;
    (left, written())
}

#[tokio::test]
async fn goes_on_from_the_starts_of_an_earlier_version() {
    let provider = Provider::start();
    let (left, log) = resumed(&provider, &provider.started(&[])).await;
    let pid = provider.0.id().to_string();
    assert_eq!(left["seen"][pid], provider.started(&[("TZ", "UTC")]));
    assert!(!log.contains("session.programs_unread"), "{log}");
}

#[tokio::test]
async fn says_so_when_the_starts_of_an_earlier_version_tell_nothing() {
    let (_, log) = resumed(&Provider::start(), "Wed Dec 2 20:00:00 2026").await;
    let unread = log.matches("session.programs_unread").count();
    assert_eq!(unread, 1, "{log}");
}
