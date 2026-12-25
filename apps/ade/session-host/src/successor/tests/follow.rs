//! The session host's composition around its successor: `Host::occupied` and the resident
//! follow loop, driven with a core that opens nothing.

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

use super::{OTHER, OWN, executable, following, install};
use crate::claims::Claims;
use crate::diagnostics::Diagnostics;
use crate::host::{Host, Kept};
use crate::session::{Run, SessionHandle};
use crate::successor::{Following, SETTLED, Successor, version_line};
use crate::turns::Turns;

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

    async fn open(
        &self,
        _: &str,
        _: Option<ConversationMode>,
        _: Vec<String>,
    ) -> Result<Launch, Failure> {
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

/// The resident follow looks at the installed file before it asks the core: a file installed
/// before a check whose core answers late is seen at that check and hands over `SETTLED` later,
/// not one interval after it.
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
        None,
    ));
    assert_eq!(handed.await.unwrap(), path);
    let waited = started.elapsed();
    follow.abort();
    assert!(waited >= SETTLED, "{waited:?}");
    assert!(waited < SETTLED + late, "{waited:?}");
}

#[cfg(unix)]
#[tokio::test(start_paused = true)]
async fn follow_counts_a_file_installed_while_the_core_answers_from_when_it_was_seen() {
    let directory = tempfile::tempdir().unwrap();
    // An install that also replaces `lervo` keeps the core's first answer this long.
    let answer = Duration::from_secs(50);
    let host = Arc::new(host(&directory, answer));
    let path = executable(&directory);
    install(&path, &version_line(OWN));
    let (successor, handed) =
        Successor::settling(Following::at(path.clone()), OWN.to_owned(), SETTLED);
    let follow = tokio::spawn(crate::resident::follow(
        Arc::downgrade(&host),
        Some(successor),
        None,
    ));
    let into_the_answer = Duration::from_secs(40);
    tokio::time::sleep(into_the_answer).await;
    install(&path, &version_line(OTHER));
    let installed = Instant::now();
    assert_eq!(handed.await.unwrap(), path);
    let stood = installed.elapsed();
    follow.abort();
    // Seen at the check that waited for the core to answer, and settled from then.
    assert_eq!(stood, answer - into_the_answer + SETTLED);
}

#[cfg(unix)]
#[tokio::test(start_paused = true)]
async fn follow_looks_again_once_the_file_has_stood_rather_than_at_the_next_interval() {
    let directory = tempfile::tempdir().unwrap();
    let host = Arc::new(host(&directory, Duration::ZERO));
    let path = executable(&directory);
    install(&path, &version_line(OWN));
    // Between two of the follow's 15 s intervals, so a check at the next interval would come late.
    let settled = Duration::from_secs(20);
    let (successor, handed) =
        Successor::settling(Following::at(path.clone()), OWN.to_owned(), settled);
    install(&path, &version_line(OTHER));
    let started = Instant::now();
    let follow = tokio::spawn(crate::resident::follow(
        Arc::downgrade(&host),
        Some(successor),
        None,
    ));
    assert_eq!(handed.await.unwrap(), path);
    let waited = started.elapsed();
    follow.abort();
    assert_eq!(waited, settled);
}
