// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::sync::{Arc, Mutex};
use std::time::Duration;

use lervo_session_core::ports::CoreReport;
use lervo_session_protocol::core_link::CoreLinkCodec;
use serde_json::{Map, Value, json};

#[cfg(unix)]
use programs::{install, install_stand_in};

use super::{Followed, Link, LinkError, Route};
use crate::sinks::Sinks;

#[cfg(unix)]
#[path = "../../tests/programs/mod.rs"]
mod programs;

fn list() -> Map<String, Value> {
    let Value::Object(request) = json!({
        "kind": "core.command",
        "command": "workspace.list",
        "arguments": {},
    }) else {
        unreachable!()
    };
    request
}

#[cfg(unix)]
#[tokio::test]
async fn keeps_a_pinned_request_off_a_draining_process_but_serves_its_holders() {
    let directory = std::env::temp_dir().join(format!("lervo-link-pinned-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let program = directory.join("lervo");
    install_stand_in(&program);
    let sinks = Arc::new(Sinks::default());
    let reported = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&reported);
    sinks.report_to(Arc::new(move |report| sink.lock().unwrap().push(report)));
    let link = Arc::new(Link::new(
        program.display().to_string(),
        vec!["current".to_owned()],
        CoreLinkCodec::new().unwrap(),
        sinks,
    ));
    let deadline = Duration::from_secs(10);
    let ask = |route| link.request(list(), deadline, route, false);
    let (_, first) = ask(Route::Current).await.unwrap();
    let pin = link.pin(first).unwrap().for_turn();
    // A decoder's request pin, taken in a turn or outside one, is not a turn of its own.
    let request = link.pin(first).unwrap();
    let upgrade = || {
        let mut text = std::fs::read_to_string(&program).unwrap();
        text.push_str("# upgraded\n");
        install(&program, &text);
    };
    upgrade();
    assert!(matches!(
        link.follow(deadline).await,
        Followed::Swapped(generation, _) if generation == first + 1
    ));
    assert!(link.runs(first), "a held process drains");
    drop(request);
    assert!(link.runs(first), "the turn still holds it");
    // The log says why the old process still runs: one decoder's turn holds it, and a request
    // pin that is not yet sent holds it too.
    let swapped = || -> Vec<_> {
        reported
            .lock()
            .unwrap()
            .iter()
            .filter(|report| matches!(report, CoreReport::CoreSwapped { .. }))
            .cloned()
            .collect()
    };
    assert_eq!(
        swapped(),
        [CoreReport::CoreSwapped {
            generation: first + 1,
            replaced: first,
            held: 1,
            pinned: 1,
            waiting: 0,
        }]
    );
    // A request pinned to a generation keeps the documented meaning: only while current.
    assert!(matches!(
        ask(Route::Only(first)).await,
        Err(LinkError::Replaced)
    ));
    assert!(ask(Route::Holder(first)).await.is_ok());
    let (_, answered) = ask(Route::Current).await.unwrap();
    assert_eq!(answered, first + 1);
    drop(pin);
    assert!(!link.runs(first), "a settled draining process ends");
    assert!(matches!(
        ask(Route::Holder(first)).await,
        Err(LinkError::Replaced)
    ));
    assert!(link.pin(first).is_none(), "an ended process takes no pin");
    assert_eq!(link.follow(deadline).await, Followed::Current);
    // A request pin alone, with no turn, keeps the process until it drops but holds no turn.
    // Orin's review of #1317: before it is sent, it counted nowhere, so an entry of all zeros
    // stood beside a process that kept running.
    let request = link.pin(first + 1).unwrap();
    upgrade();
    assert!(matches!(
        link.follow(deadline).await,
        Followed::Swapped(generation, _) if generation == first + 2
    ));
    assert_eq!(
        swapped().last(),
        Some(&CoreReport::CoreSwapped {
            generation: first + 2,
            replaced: first + 1,
            held: 0,
            pinned: 1,
            waiting: 0,
        })
    );
    assert!(link.runs(first + 1), "a pinned request drains");
    drop(request);
    assert!(!link.runs(first + 1));
}
