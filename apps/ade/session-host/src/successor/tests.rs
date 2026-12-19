// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use lervo_session_core::ports::{
    CommandOutcome, ConversationMode, Core, Disconnected, Failure, FailureCode, Launch,
    TranscriptPage,
};
use lervo_session_protocol::Identifier;
use lervo_session_protocol::codec::MessageCodec;
use lervo_session_transport::handshake::HostIdentity;
use lervo_session_transport::token::Token;
use serde_json::{Map, Value};
use tokio::time::Instant;

use super::version::{ask_version, version_in};
use super::{Following, SETTLED, Successor, Watching, stamp, version_line};
use crate::claims::Claims;
use crate::diagnostics::Diagnostics;
use crate::host::{Host, Kept};
use crate::session::{Run, SessionHandle};
use crate::turns::Turns;

const OWN: &str = "0.28.0+1111111111111111";
const OTHER: &str = "0.28.1+2222222222222222";

/// Puts a file that prints `line` with `--version` at `path`, as an install does: a new file
/// renamed over the old one.
#[cfg(unix)]
fn install(path: &Path, line: &str) {
    use std::os::unix::fs::PermissionsExt;
    let next = path.with_extension("next");
    std::fs::write(&next, format!("#!/bin/sh\necho '{line}'\n")).unwrap();
    std::fs::set_permissions(&next, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::rename(&next, path).unwrap();
}

fn executable(directory: &tempfile::TempDir) -> PathBuf {
    directory.path().join("lervo-session-host")
}

#[cfg(unix)]
fn following(
    directory: &tempfile::TempDir,
) -> (Successor, tokio::sync::oneshot::Receiver<PathBuf>) {
    let path = executable(directory);
    install(&path, &version_line(OWN));
    Successor::settling(Following::at(path), OWN.to_owned(), Duration::ZERO)
}

/// A core that opens nothing; the session host's own records decide what is occupied. Its first
/// answer to `follow_install` takes `first_answer`.
struct Unreached {
    first_answer: Duration,
    answered: AtomicBool,
}

impl Core for Unreached {
    type Decoder = Disconnected;

    async fn follow_install(&self) -> bool {
        if !self.answered.swap(true, Ordering::Relaxed) {
            tokio::time::sleep(self.first_answer).await;
        }
        false
    }

    fn decoder(&self, _launch: &Launch) -> Disconnected {
        Disconnected
    }

    async fn open(&self, _: &str, _: Option<ConversationMode>) -> Result<Launch, Failure> {
        Err(Failure::new(FailureCode::ApplicationUnavailable))
    }

    async fn command(&self, _: &str, _: Map<String, Value>) -> Result<CommandOutcome, Failure> {
        Err(Failure::new(FailureCode::ApplicationUnavailable))
    }

    async fn transcript(
        &self,
        _: &str,
        _: Option<&str>,
        _: Option<&str>,
        _: u64,
        _: u64,
    ) -> Result<TranscriptPage, Failure> {
        Err(Failure::new(FailureCode::ApplicationUnavailable))
    }
}

fn host(directory: &tempfile::TempDir, first_answer: Duration) -> Host<Unreached> {
    let identity = HostIdentity {
        host_id: "host_test".to_owned(),
        name: "lervo-session-host".to_owned(),
        version: OWN.to_owned(),
    };
    let kept = Kept {
        indexes: directory.path().join("indexes"),
        claims: Claims::new(directory.path().join("claims")),
        turns: Turns::open(directory.path().join("turns.json")).0,
    };
    let core = Unreached {
        first_answer,
        answered: AtomicBool::new(false),
    };
    Host::new(
        core,
        MessageCodec::new().unwrap(),
        Token::generate().unwrap(),
        identity,
        Diagnostics::disabled(),
        kept,
    )
}

#[test]
fn finds_another_file_only_once_it_has_stood_unchanged() {
    let directory = tempfile::tempdir().unwrap();
    let first = directory.path().join("first");
    let second = directory.path().join("second");
    std::fs::write(&first, "a").unwrap();
    std::fs::write(&second, "b").unwrap();
    let (first, second) = (stamp(&first), stamp(&second));
    let settled = Duration::from_secs(60);
    let start = Instant::now();
    let mut watching = Watching {
        known: first.clone(),
        other: None,
    };
    assert_eq!(
        watching.observe(first.clone(), start, settled),
        None,
        "the known file"
    );
    assert_eq!(
        watching.observe(second.clone(), start, settled),
        None,
        "first seen"
    );
    let early = start + settled - Duration::from_millis(1);
    assert_eq!(watching.observe(second.clone(), early, settled), None);
    assert_eq!(
        watching.observe(second.clone(), start + settled, settled),
        second
    );
    assert_eq!(
        watching.observe(None, start + settled, settled),
        None,
        "gone"
    );
    assert_eq!(
        watching.observe(second.clone(), start + settled * 2, settled),
        None,
        "counts again from when it came back"
    );
    let mut unstamped = Watching {
        known: None,
        other: None,
    };
    for at in [start, start + settled * 2] {
        assert_eq!(unstamped.observe(second.clone(), at, settled), None);
    }
}

#[test]
fn reads_only_the_line_version_prints() {
    assert_eq!(
        version_in(&format!("{}\n", version_line(OWN))).as_deref(),
        Some(OWN)
    );
    for output in [
        "",
        "lervo-session-host ",
        "usage: lervo-session-host",
        "lervo 0.28.0",
    ] {
        assert_eq!(version_in(output), None, "{output:?}");
    }
    assert_eq!(version_in("lervo-session-host 0.28.0 extra"), None);
}

#[cfg(unix)]
#[tokio::test]
async fn hands_over_to_an_installed_file_of_another_version_once_nothing_is_occupied() {
    let directory = tempfile::tempdir().unwrap();
    let (mut successor, mut handed) = following(&directory);
    let diagnostics = Diagnostics::disabled();
    install(&executable(&directory), &version_line(OTHER));
    successor
        .check(Instant::now(), || false, &diagnostics)
        .await;
    assert!(handed.try_recv().is_err(), "first seen, not yet settled");
    successor.check(Instant::now(), || true, &diagnostics).await;
    assert!(
        handed.try_recv().is_err(),
        "work that would be cut holds it"
    );
    successor.check(Instant::now(), || true, &diagnostics).await;
    assert!(handed.try_recv().is_err());
    successor
        .check(Instant::now(), || false, &diagnostics)
        .await;
    assert_eq!(handed.try_recv().unwrap(), executable(&directory));
}

/// What `resident::follow` asks: a turn the core started holds the handover even while every
/// session is free, an occupied session holds it once no turn runs, and it happens once both
/// are free.
#[cfg(unix)]
#[tokio::test]
async fn hands_over_only_once_no_turn_runs_and_no_session_is_occupied() {
    let directory = tempfile::tempdir().unwrap();
    let host = host(&directory, Duration::ZERO);
    let (mut successor, mut handed) = following(&directory);
    let diagnostics = Diagnostics::disabled();
    let (session, _commands, run) = SessionHandle::new(ConversationMode::Native, 1);
    let (workspace, id) = (
        Identifier::try_from("wks_1").unwrap(),
        Identifier::try_from("ses_1").unwrap(),
    );
    host.registry().insert(workspace, id, session);
    run.send_replace(Run::Free);
    host.room.turns.runs_ahead("ses_2");
    install(&executable(&directory), &version_line(OTHER));
    for _ in 0..2 {
        successor
            .check(Instant::now(), || host.occupied(), &diagnostics)
            .await;
    }
    assert!(successor.found.is_some(), "found");
    assert!(handed.try_recv().is_err(), "a running turn holds it");
    host.room.turns.runs("ses_2", false);
    run.send_replace(Run::Occupied);
    successor
        .check(Instant::now(), || host.occupied(), &diagnostics)
        .await;
    assert!(handed.try_recv().is_err(), "an occupied session holds it");
    run.send_replace(Run::Free);
    successor
        .check(Instant::now(), || host.occupied(), &diagnostics)
        .await;
    assert_eq!(handed.try_recv().unwrap(), executable(&directory));
}

/// The resident follow counts the settling from when its checks were due: a file first seen at
/// a check whose core answered late still hands over at the check `SETTLED` later, not one
/// interval after it.
#[cfg(unix)]
#[tokio::test(start_paused = true)]
async fn follow_settles_by_its_checks_however_long_the_core_answered() {
    let directory = tempfile::tempdir().unwrap();
    let late = Duration::from_secs(2);
    let host = Arc::new(host(&directory, late));
    let path = executable(&directory);
    install(&path, &version_line(OWN));
    let (successor, handed) =
        Successor::settling(Following::at(path.clone()), OWN.to_owned(), SETTLED);
    install(&path, &version_line(OTHER));
    let started = Instant::now();
    let follow = tokio::spawn(crate::resident::follow(
        Arc::downgrade(&host),
        Some(successor),
    ));
    assert_eq!(handed.await.unwrap(), path);
    let waited = started.elapsed();
    follow.abort();
    assert!(waited >= SETTLED, "{waited:?}");
    assert!(waited < SETTLED + late, "{waited:?}");
}

#[cfg(unix)]
#[tokio::test]
async fn stays_when_the_installed_file_names_its_own_version_or_none() {
    let directory = tempfile::tempdir().unwrap();
    let (mut successor, mut handed) = following(&directory);
    let diagnostics = Diagnostics::disabled();
    for line in [version_line(OWN), "usage".to_owned()] {
        install(&executable(&directory), &line);
        for _ in 0..3 {
            successor
                .check(Instant::now(), || false, &diagnostics)
                .await;
        }
        assert!(handed.try_recv().is_err(), "{line}");
    }
    // A later install of another version is still followed.
    install(&executable(&directory), &version_line(OTHER));
    for _ in 0..2 {
        successor
            .check(Instant::now(), || false, &diagnostics)
            .await;
    }
    assert!(handed.try_recv().is_ok());
}

#[cfg(unix)]
#[tokio::test]
async fn settles_again_when_another_install_replaces_the_file_it_found() {
    let directory = tempfile::tempdir().unwrap();
    let path = executable(&directory);
    install(&path, &version_line(OWN));
    let settled = Duration::from_secs(60);
    let (mut successor, mut handed) =
        Successor::settling(Following::at(path.clone()), OWN.to_owned(), settled);
    let diagnostics = Diagnostics::disabled();
    let start = Instant::now();
    install(&path, &version_line(OTHER));
    successor.check(start, || true, &diagnostics).await;
    successor
        .check(start + settled, || true, &diagnostics)
        .await;
    assert!(successor.found.is_some());
    install(&path, &version_line("0.28.2+3333333333333333"));
    successor
        .check(start + settled, || false, &diagnostics)
        .await;
    assert!(handed.try_recv().is_err(), "the newer file has not settled");
    successor
        .check(start + settled * 2, || false, &diagnostics)
        .await;
    assert_eq!(handed.try_recv().unwrap(), path);
}

#[cfg(unix)]
#[test]
fn ends_a_file_that_does_not_answer_in_time() {
    use std::os::unix::fs::PermissionsExt;
    let directory = tempfile::tempdir().unwrap();
    let path = executable(&directory);
    std::fs::write(&path, "#!/bin/sh\nsleep 30\n").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    let started = std::time::Instant::now();
    assert_eq!(ask_version(&path, Duration::from_millis(200)), None);
    assert!(started.elapsed() < Duration::from_secs(5));
}
