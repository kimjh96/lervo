//! The order in which a program that took over in place goes on: every session is taken up before
//! the core hears anything, driven with a core that records what reaches it.

// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::fs::File;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use lervo_session_core::deliveries::{CallSink, RunningTurns};
use lervo_session_core::ports::{
    CarriedDecoder, CommandOutcome, ConversationMode, Core, Decoded, Failure, FailureCode, Launch,
    StreamDecoder,
};
use lervo_session_core::signals::BackgroundCounts;
use lervo_session_stream::{LentFile, StreamCommand, StreamProcess};
use lervo_session_transport::handshake::HostIdentity;
use lervo_session_transport::paths::Layout;
use serde_json::{Map, Value, json};

use super::record::{Carried, CarriedSession, Record};
use crate::login_path::LoginPath;
use crate::serve::{Begin, Ended, Start, run_following};

/// Its provider wrote something while the program was replaced.
const WROTE: &str = "ses_wrote";
/// It cannot be taken up.
const GONE: &str = "ses_gone";
/// Its turn runs, and taking it up takes `LATE`.
const IN_TURN: &str = "ses_in_turn";
const LATE: Duration = Duration::from_millis(300);
/// How long everything expected may take before the test looks at what came.
const PATIENCE: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, PartialEq, Eq)]
enum Heard {
    TakenUp(String),
    /// The core was reached, with the sessions whose turn runs.
    Woken(Vec<String>),
    Output(String),
    Exited(String),
}

type Log = Arc<Mutex<Vec<Heard>>>;

struct Recording {
    heard: Log,
    running: Mutex<Option<RunningTurns>>,
}

struct Decoder {
    session: String,
    heard: Log,
}

impl StreamDecoder for Decoder {
    async fn send(&mut self, _: &str) -> (Vec<u8>, Vec<Decoded>) {
        (Vec::new(), Vec::new())
    }

    async fn output(&mut self, _: &[u8]) -> Vec<Decoded> {
        let heard = Heard::Output(self.session.clone());
        self.heard.lock().unwrap().push(heard);
        Vec::new()
    }
}

impl Core for Recording {
    type Decoder = Decoder;

    fn decoder(&self, launch: &Launch) -> Decoder {
        unreachable!("no session starts: {}", launch.session_id)
    }

    fn carried_decoder(&self, carried: CarriedDecoder) -> Option<Decoder> {
        let session = carried.session_id;
        if session == GONE {
            return None;
        }
        if session == IN_TURN {
            std::thread::sleep(LATE);
        }
        let heard = Arc::clone(&self.heard);
        heard.lock().unwrap().push(Heard::TakenUp(session.clone()));
        Some(Decoder { session, heard })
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

    async fn session_exited(
        &self,
        session: &str,
        _: Option<u8>,
        _: Option<&str>,
        _: Option<BackgroundCounts>,
    ) {
        let heard = Heard::Exited(session.to_owned());
        self.heard.lock().unwrap().push(heard);
    }

    fn report_calls(&self, _: CallSink, running: RunningTurns) {
        *self.running.lock().unwrap() = Some(running);
    }

    fn wake(&self) {
        let turns = self.running.lock().unwrap().as_ref().unwrap()().turns;
        self.heard.lock().unwrap().push(Heard::Woken(turns));
    }
}

/// A session as the last program left it, whose provider runs `script`.
async fn left(session: &str, channel: u32, script: &str, in_turn: bool) -> CarriedSession {
    let provider = StreamProcess::spawn(&StreamCommand {
        program: "/bin/sh".to_owned(),
        arguments: vec!["-c".to_owned(), script.to_owned()],
        environment: Vec::new(),
        environment_remove: Vec::new(),
        working_directory: std::env::temp_dir(),
        run: format!("run_{session}"),
    })
    .unwrap();
    let process = provider.hand().await.unwrap();
    // The program that is replaced drops nothing, so its provider and the pipes stay.
    std::mem::forget(provider);
    serde_json::from_value(json!({
        "workspace": null,
        "channel": channel,
        "native": {
            "session": session,
            "process": process,
            "decoder": {
                "provider": "any",
                "sessionId": session,
                "inTurn": in_turn,
                "stopInput": null,
            },
            "inTurn": in_turn,
            "waiting": [],
            "firstTurn": { "failing": null, "succeeded": true, "failed": null },
            "background": null,
            "family": null,
        },
    }))
    .unwrap()
}

/// Leaves `sessions` in `layout` for the next program of this process.
fn leave(layout: &Layout, sessions: Vec<CarriedSession>) {
    let lock = File::create(&layout.lock).unwrap();
    let lent = LentFile::lend(&lock).unwrap();
    std::mem::forget(lock);
    let carried = Carried {
        next_channel: 10,
        sessions,
        ..Carried::default()
    };
    Record::new(lent, carried)
        .write(&layout.taking_over)
        .unwrap();
}

/// The core is told once which turns run, and gives each it does not hear of once more. So neither
/// what a provider wrote nor a session's end reaches it while another session is still to be taken
/// up.
#[tokio::test]
async fn the_core_hears_nothing_before_every_session_is_taken_up() {
    let directory = tempfile::tempdir().unwrap();
    let layout = Layout::at(directory.path());
    let sessions = vec![
        left(WROTE, 1, "echo written; exec cat", false).await,
        left(GONE, 2, "exec cat", false).await,
        left(IN_TURN, 3, "exec cat", true).await,
    ];
    leave(&layout, sessions);
    let heard = Log::default();
    let core = Recording {
        heard: Arc::clone(&heard),
        running: Mutex::new(None),
    };
    let identity = HostIdentity {
        host_id: "host_test".to_owned(),
        name: "lervo-session-host".to_owned(),
        version: "1.0.0".to_owned(),
    };
    let start = Start {
        following: None,
        login_path: LoginPath::Given,
        begin: Begin::InPlace,
    };
    let (output, exited) = (
        Heard::Output(WROTE.to_owned()),
        Heard::Exited(GONE.to_owned()),
    );
    let all_came = async {
        let came = || {
            let heard = heard.lock().unwrap();
            heard.contains(&output) && heard.contains(&exited)
        };
        let _ = tokio::time::timeout(PATIENCE, async {
            while !came() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
    };
    let ended = run_following(&layout, core, identity, start, all_came).await;
    assert_eq!(ended.unwrap(), Ended::Shutdown);

    let heard = heard.lock().unwrap();
    let first = [
        Heard::TakenUp(WROTE.to_owned()),
        Heard::TakenUp(IN_TURN.to_owned()),
        Heard::Woken(vec![IN_TURN.to_owned()]),
    ];
    assert_eq!(heard.get(..first.len()), Some(&first[..]), "{heard:?}");
    assert!(heard.contains(&output), "{heard:?}");
    let ends = heard.iter().filter(|&one| *one == exited).count();
    assert_eq!(ends, 1, "{heard:?}");
}
