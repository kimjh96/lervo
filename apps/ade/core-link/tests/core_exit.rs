//! How the link reports a resident process that ended, and what the process wrote to standard
//! error, against the stand-in resident process (session-host protocol, "Privacy and failure").
//!
//! On 2026-11-30 two resident processes ended and left no trace: their standard error went
//! nowhere, and nothing recorded how they ended.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

mod held_answer;
mod programs;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use held_answer::while_slow_waits;
use lervo_core_link::CoreLink;
use lervo_session_core::ports::{Core, CoreReport, FailureCode, StreamDecoder};
use programs::{install, install_stand_in};
use serde_json::{Map, Value, json};

/// A stand-in resident process the test may upgrade, its starts, and what the link sent on.
struct Resident {
    core: CoreLink,
    program: PathBuf,
    starts: PathBuf,
    reports: Arc<Mutex<Vec<CoreReport>>>,
    /// What the stand-in wrote to standard error, by generation.
    errors: Arc<Mutex<Vec<(u64, String)>>>,
}

impl Resident {
    fn new(name: &str) -> Self {
        let directory =
            std::env::temp_dir().join(format!("lervo-core-exit-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).unwrap();
        let program = directory.join("lervo");
        install_stand_in(&program);
        let starts = directory.join("starts");
        let core = CoreLink::new(
            program.display().to_string(),
            vec![
                "current".to_owned(),
                String::new(),
                starts.display().to_string(),
            ],
        )
        .unwrap();
        let reports = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&reports);
        core.report_to(Arc::new(move |report| kept.lock().unwrap().push(report)));
        let errors = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&errors);
        core.errors_to(Arc::new(move |generation, bytes: &[u8]| {
            let text = String::from_utf8_lossy(bytes).into_owned();
            kept.lock().unwrap().push((generation, text));
        }));
        Self {
            core,
            program,
            starts,
            reports,
            errors,
        }
    }

    async fn list(&self) {
        self.core
            .command("workspace.list", Map::new())
            .await
            .unwrap();
    }

    /// The IDs of the processes the stand-in ran as, in the order they started.
    fn pids(&self) -> Vec<u32> {
        std::fs::read_to_string(&self.starts)
            .unwrap_or_default()
            .lines()
            .map(|line| line.parse().unwrap())
            .collect()
    }

    /// The first end of a resident process the link reported. It arrives on its own time.
    async fn exit(&self) -> Exit {
        for _ in 0..500 {
            if let Some(CoreReport::CoreExited {
                pid,
                generation,
                exit_code,
                signal,
                in_flight,
                cause,
                ..
            }) = self
                .reports
                .lock()
                .unwrap()
                .iter()
                .find(|report| matches!(report, CoreReport::CoreExited { .. }))
                .cloned()
            {
                return Exit {
                    pid,
                    generation,
                    exit_code,
                    signal,
                    in_flight,
                    cause,
                };
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the link reported no ended process");
    }
}

/// A reported end, without its uptime.
#[derive(Debug, PartialEq, Eq)]
struct Exit {
    pid: Option<u32>,
    generation: u64,
    exit_code: Option<i32>,
    signal: Option<i32>,
    in_flight: u64,
    cause: &'static str,
}

#[tokio::test]
async fn reports_a_process_that_ended_on_its_own_and_keeps_what_it_said() {
    let resident = Resident::new("exited");
    resident.list().await;
    let Value::Object(arguments) = json!({"instruction": "crash", "repository": "prj_1"}) else {
        unreachable!()
    };
    let crashed = resident
        .core
        .command("workspace.start", arguments)
        .await
        .unwrap_err();
    assert_eq!(crashed.code, FailureCode::ApplicationUnavailable);
    assert_eq!(
        resident.exit().await,
        Exit {
            pid: Some(resident.pids()[0]),
            generation: 1,
            exit_code: Some(1),
            signal: None,
            // The command that ended it waited for its answer.
            in_flight: 1,
            cause: "exited",
        }
    );
    // Its standard error is read on its own time, so it may arrive after the report.
    let mut said = Vec::new();
    for _ in 0..500 {
        said = resident.errors.lock().unwrap().clone();
        if !said.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(said, [(1, "resident crashed\n".to_owned())]);
}

#[tokio::test]
async fn reports_the_signal_that_ended_a_process() {
    let resident = Resident::new("signal");
    resident.list().await;
    let pid = resident.pids()[0];
    let killed = std::process::Command::new("kill")
        .args(["-KILL", &pid.to_string()])
        .status()
        .unwrap();
    assert!(killed.success());
    assert_eq!(
        resident.exit().await,
        Exit {
            pid: Some(pid),
            generation: 1,
            exit_code: None,
            signal: Some(9),
            in_flight: 0,
            cause: "exited",
        }
    );
    // The next request starts a new process, as after any end.
    resident.list().await;
    assert_eq!(resident.pids().len(), 2);
}

#[tokio::test]
async fn reports_a_process_the_session_host_let_go_as_released() {
    let resident = Resident::new("released");
    resident.list().await;
    // An upgrade swaps the process, and the old one, which nothing holds, is let go.
    let mut text = std::fs::read_to_string(&resident.program).unwrap();
    text.push_str("# upgraded\n");
    install(&resident.program, &text);
    assert!(!resident.core.follow_install().await);
    assert_eq!(resident.pids().len(), 2);
    // The swap is reported first, with nothing that keeps the old process draining.
    assert_eq!(
        resident.reports.lock().unwrap().first(),
        Some(&CoreReport::CoreSwapped {
            generation: 2,
            replaced: 1,
            held: 0,
            pinned: 0,
            waiting: 0,
        })
    );
    assert_eq!(
        resident.exit().await,
        Exit {
            pid: Some(resident.pids()[0]),
            generation: 1,
            exit_code: Some(0),
            signal: None,
            in_flight: 0,
            cause: "released",
        }
    );
}

#[tokio::test]
async fn counts_the_turns_that_hold_a_swapped_process_and_not_their_requests() {
    // Orin's review of #1317: `held` counted pins, and a decoder takes one for each request too,
    // so a turn with a request on its way read as two turns.
    let resident = Resident::new("held");
    let Value::Object(arguments) = json!({"instruction": "go", "repository": "prj_1"}) else {
        unreachable!()
    };
    let launch = resident
        .core
        .command("workspace.start", arguments)
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut decoder = resident.core.decoder(&launch);
    let upgrade = || {
        let mut text = std::fs::read_to_string(&resident.program).unwrap();
        text.push_str("# upgraded\n");
        install(&resident.program, &text);
    };
    let swaps = || -> Vec<CoreReport> {
        resident
            .reports
            .lock()
            .unwrap()
            .iter()
            .filter(|report| matches!(report, CoreReport::CoreSwapped { .. }))
            .cloned()
            .collect()
    };
    let swapped = |generation, held| CoreReport::CoreSwapped {
        generation,
        replaced: generation - 1,
        held,
        pinned: 0,
        waiting: 0,
    };
    // A turn streams a message on the first process when the installed CLI changes: one turn
    // holds it.
    decoder.send("hi").await;
    decoder.output(b"stream\n").await;
    upgrade();
    assert!(!resident.core.follow_install().await);
    assert_eq!(swaps(), [swapped(2, 1)]);
    // Once the turn ends, the old process is let go, and a swap between turns finds none.
    decoder.output(b"finish\n").await;
    assert_eq!(resident.exit().await.cause, "released");
    upgrade();
    assert!(!resident.core.follow_install().await);
    assert_eq!(swaps(), [swapped(2, 1), swapped(3, 0)]);
}

#[tokio::test]
async fn counts_a_sent_request_that_waits_for_its_answer_across_a_swap() {
    // Orin's review of #1317: every swap the tests made found no request waiting, so a `waiting`
    // that always read 0 passed them all.
    let resident = Resident::new("waiting");
    let Value::Object(arguments) = json!({"instruction": "go", "repository": "prj_1"}) else {
        unreachable!()
    };
    let launch = resident
        .core
        .command("workspace.start", arguments)
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut decoder = resident.core.decoder(&launch);
    decoder.send("hi").await;
    decoder.output(b"finish\n").await;
    // Between turns, the decoder sends "slow", which the process holds; the installed CLI
    // changes while the request waits.
    let swap = while_slow_waits(&resident.starts, async {
        let mut text = std::fs::read_to_string(&resident.program).unwrap();
        text.push_str("# upgraded\n");
        install(&resident.program, &text);
        assert!(!resident.core.follow_install().await);
    });
    tokio::join!(decoder.send("slow"), swap);
    let swapped = resident
        .reports
        .lock()
        .unwrap()
        .iter()
        .find(|report| matches!(report, CoreReport::CoreSwapped { .. }))
        .cloned();
    // The request's pin holds the old process, and the request waits for its answer there.
    assert_eq!(
        swapped,
        Some(CoreReport::CoreSwapped {
            generation: 2,
            replaced: 1,
            held: 0,
            pinned: 1,
            waiting: 1,
        })
    );
}

/// A resident process that cannot start, as when the session host has no login `PATH`
/// (2026-12-21, pli_1ba304e2), is logged with why and fails with that reason, not as a bare
/// unreachable core.
#[tokio::test]
async fn logs_why_a_resident_process_could_not_be_started_and_fails_with_it() {
    let directory =
        std::env::temp_dir().join(format!("lervo-core-not-started-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    let not_runnable = directory.join("lervo");
    // Written in place: nobody may run this file, so no start of it depends on who holds it open.
    std::fs::write(&not_runnable, "#!/bin/sh\n").unwrap();
    for (program, cause) in [
        (
            directory.join("missing").display().to_string(),
            "core_program_not_found",
        ),
        (not_runnable.display().to_string(), "core_program_denied"),
    ] {
        let core = CoreLink::new(program.clone(), Vec::new()).unwrap();
        let reports = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&reports);
        core.report_to(Arc::new(move |report| kept.lock().unwrap().push(report)));
        let failure = core
            .command("workspace.list", Map::new())
            .await
            .err()
            .unwrap();
        assert_eq!(failure.code, FailureCode::ApplicationUnavailable);
        assert_eq!(failure.reason, Some(cause));
        assert_eq!(
            reports.lock().unwrap().as_slice(),
            [CoreReport::CoreNotStarted {
                generation: 1,
                program,
                cause,
            }]
        );
    }
    let _ = std::fs::remove_dir_all(&directory);
}
