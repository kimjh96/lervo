//! How the link reports a resident process that ended, and what the process wrote to standard
//! error, against the stand-in resident process (session-host protocol, "Privacy and failure").
//!
//! On 2026-11-30 two resident processes ended and left no trace: their standard error went
//! nowhere, and nothing recorded how they ended.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use lervo_core_link::CoreLink;
use lervo_session_core::ports::{Core, CoreReport, FailureCode};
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
        std::fs::copy(
            format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR")),
            &program,
        )
        .unwrap();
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
            }) = self.reports.lock().unwrap().first().cloned()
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
    // The upgrade is staged beside the program before any start and renamed over it later. On
    // Linux, writing the program in place leaves it open for writing in any child another test
    // forks before exec, and the link's next start then fails with "Text file busy". The rename
    // also leaves the running process its own script.
    let staged = resident.program.with_file_name("lervo.next");
    std::fs::copy(&resident.program, &staged).unwrap();
    let mut text = std::fs::read_to_string(&staged).unwrap();
    text.push_str("# upgraded\n");
    std::fs::write(&staged, text).unwrap();
    resident.list().await;
    // An upgrade swaps the process, and the old one, which nothing holds, is let go.
    std::fs::rename(&staged, &resident.program).unwrap();
    assert!(!resident.core.follow_install().await);
    assert_eq!(resident.pids().len(), 2);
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
