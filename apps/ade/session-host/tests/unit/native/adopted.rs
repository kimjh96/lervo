//! A session taken up from a program from before 2026-12-27, which left start times in the host's
//! zone under `family`: they reach what the session goes on from.

use std::sync::Arc;

use lervo_session_core::ports::{
    CarriedDecoder, CommandOutcome, ConversationMode, Core, Failure, FailureCode, Launch,
};
use lervo_session_stream::family::Inputs;
use lervo_session_stream::{StreamCommand, StreamProcess};
use serde_json::{Map, Value, json};
use tokio::sync::watch;

use super::{Lines, around, until};
use crate::diagnostics::Diagnostics;
use crate::native::{Ask, CarriedNative, IndexPlace, adopt};
use crate::turns::Turns;

/// The log's size limit, which one entry stays far below.
const LOG_BYTES: u64 = 65_536;
/// A start that no process of this test has, so it tells nothing about the provider.
const ANOTHER_START: &str = "Wed Dec 2 20:00:00 2020";

/// A core that takes up a carried decoder and is asked for nothing else.
struct TakesUp;

impl Core for TakesUp {
    type Decoder = Lines;

    fn decoder(&self, launch: &Launch) -> Lines {
        unreachable!("no session starts: {}", launch.session_id)
    }

    fn carried_decoder(&self, _: CarriedDecoder) -> Option<Lines> {
        Some(Lines::default())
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
}

/// The session `ses_1` as such a program left it, whose provider it saw start at `started`.
async fn left(started: &str) -> CarriedNative {
    let provider = StreamProcess::spawn(&StreamCommand {
        program: "/bin/cat".to_owned(),
        arguments: Vec::new(),
        environment: Vec::new(),
        environment_remove: Vec::new(),
        working_directory: std::env::temp_dir(),
        run: "run_1".to_owned(),
    })
    .unwrap();
    let pid = provider.id().unwrap();
    let process = provider.hand().await.unwrap();
    // The program that is replaced drops nothing, so its provider and the pipes stay.
    std::mem::forget(provider);
    serde_json::from_value(json!({
        "session": "ses_1",
        "process": process,
        "decoder": {
            "provider": "lines", "sessionId": "ses_1", "inTurn": false, "stopInput": null,
        },
        "inTurn": false,
        "waiting": [],
        "firstTurn": { "failing": null, "succeeded": true, "failed": null },
        "background": null,
        "family": {
            "seen": { pid.to_string(): started },
            "told": {}, "stays": {}, "unsure": {}, "commands": {},
        },
    }))
    .unwrap()
}

/// Only a session that read the earlier starts can say that they tell nothing.
#[tokio::test]
async fn reads_the_starts_an_earlier_version_left() {
    let directory = tempfile::tempdir().unwrap();
    let log = directory.path().join("diagnostics.jsonl");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let indexes = IndexPlace {
        root: directory.path().join("indexes"),
        in_use: Vec::new(),
        diagnostics: Diagnostics::open(log.clone(), LOG_BYTES),
    };
    let around = around(&turns, watch::channel(Ask::GoOn).1, Inputs::default());
    let left = left(ANOTHER_START).await;
    let _adopted = adopt(&TakesUp, left, 1, &indexes, around, Box::new(|_, _, _| {})).unwrap();
    until("the unread starts are recorded", || {
        let written = std::fs::read_to_string(&log).unwrap_or_default();
        written.lines().any(|line| {
            let entry: Value = serde_json::from_str(line).unwrap_or_default();
            entry["event"] == "session.programs_unread" && entry["session"] == "ses_1"
        })
    })
    .await;
}
