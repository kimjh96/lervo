//! The turns a resident core sends on its own, and what it is told of them, against a stand-in
//! resident process.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use lervo_core_link::CoreLink;
use lervo_session_core::ports::{
    ConversationMode, Core, CoreCall, Launch, RoomDelivery, StreamDecoder,
};
use serde_json::{Map, Value};

/// The stand-in of `release` that collects the requests it receives in `reports`.
fn reporting(release: &str, reports: &std::path::Path) -> CoreLink {
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    CoreLink::new(
        path,
        vec![release.to_owned(), reports.display().to_string()],
    )
    .unwrap()
}

fn none() -> Map<String, Value> {
    Map::new()
}

/// What `core` says about delivered turns from now on.
fn calls(core: &CoreLink) -> tokio::sync::mpsc::UnboundedReceiver<CoreCall> {
    let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
    core.report_calls(Box::new(move |call| {
        let _ = sender.send(call);
    }));
    receiver
}

/// The next `count` calls, or those that came within ten seconds.
async fn next_calls(
    calls: &mut tokio::sync::mpsc::UnboundedReceiver<CoreCall>,
    count: usize,
) -> Vec<CoreCall> {
    let mut seen = Vec::new();
    while seen.len() < count {
        match tokio::time::timeout(std::time::Duration::from_secs(10), calls.recv()).await {
            Ok(Some(call)) => seen.push(call),
            _ => break,
        }
    }
    seen
}

fn pushed() -> CoreCall {
    CoreCall::Deliver(RoomDelivery {
        delivery_id: "call_pli_1_4".to_owned(),
        workspace_id: "wsp_1".to_owned(),
        agent_id: "agt_arin".to_owned(),
        session_id: None,
        source_session_id: None,
        text: "Review the fix.".to_owned(),
    })
}

/// The lines of `kind` the stand-in collected.
fn collected(reports: &std::path::Path, kind: &str) -> Vec<String> {
    let kind = format!("\"kind\":\"{kind}\"");
    std::fs::read_to_string(reports)
        .unwrap_or_default()
        .lines()
        .filter(|line| line.contains(&kind))
        .map(str::to_owned)
        .collect()
}

/// A file for this test alone, removed first.
fn scratch(name: &str) -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!("lervo-calls-{name}-{}", std::process::id()));
    let _ = std::fs::remove_file(&path);
    path
}

#[tokio::test]
async fn starts_the_core_by_itself_and_passes_on_the_turns_it_sends() {
    let reports = scratch("wake");
    let core = reporting("calling", &reports);
    let mut seen = calls(&core);
    // No window, no session, and no command: the session host only says that it serves.
    core.wake();
    let seen = next_calls(&mut seen, 2).await;
    assert!(seen.contains(&CoreCall::Reached), "{seen:?}");
    assert!(seen.contains(&pushed()), "{seen:?}");
    core.command("workspace.list", none()).await.unwrap();
    assert_eq!(
        collected(&reports, "deliveries.watch").len(),
        1,
        "once per process"
    );
    let _ = std::fs::remove_file(&reports);
}

#[tokio::test]
async fn asks_a_core_that_takes_no_calls_for_none_and_reports_nothing_to_it() {
    let reports = scratch("older");
    let core = reporting("current", &reports);
    let mut seen = calls(&core);
    core.command("workspace.list", none()).await.unwrap();
    core.delivery_written("dlv_1", "ses_1").await;
    core.delivery_returned("dlv_2", "owner_stopped").await;
    core.owner_stopped("ses_1").await;
    assert!(!core.takes_returns());
    // It still says that the core answers, for the turns an earlier outage left waiting.
    assert_eq!(next_calls(&mut seen, 1).await, [CoreCall::Reached]);
    for kind in [
        "deliveries.watch",
        "delivery.written",
        "delivery.returned",
        "session.stopped",
    ] {
        assert_eq!(collected(&reports, kind), Vec::<String>::new(), "{kind}");
    }
    core.command("workspace.list", none()).await.unwrap();
    let _ = std::fs::remove_file(&reports);
}

#[tokio::test]
async fn reports_what_became_of_each_turn_and_the_owners_stop() {
    let reports = scratch("reports");
    let core = reporting("calling", &reports);
    let _seen = calls(&core);
    core.command("workspace.list", none()).await.unwrap();
    assert!(core.takes_returns());
    core.delivery_written("dlv_1", "ses_1").await;
    core.delivery_returned("dlv_2", "session_ended").await;
    core.owner_stopped("ses_1").await;
    let written = collected(&reports, "delivery.written");
    assert!(
        written[0].contains("\"deliveryId\":\"dlv_1\""),
        "{written:?}"
    );
    assert!(
        written[0].contains("\"sessionId\":\"ses_1\""),
        "{written:?}"
    );
    let returned = collected(&reports, "delivery.returned");
    assert!(
        returned[0].contains("\"code\":\"session_ended\""),
        "{returned:?}"
    );
    assert_eq!(collected(&reports, "session.stopped").len(), 1);
    let _ = std::fs::remove_file(&reports);
}

#[tokio::test]
async fn starts_the_core_again_by_itself_after_it_ended() {
    let (reports, starts) = (scratch("ended"), scratch("ended-starts"));
    let program = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    let arguments = [
        "calling".to_owned(),
        reports.display().to_string(),
        starts.display().to_string(),
    ];
    let core = CoreLink::new(program, arguments.to_vec()).unwrap();
    let mut seen = calls(&core);
    core.wake();
    assert_eq!(next_calls(&mut seen, 2).await.len(), 2);
    // The process ends. Nothing asks the core for anything after that.
    let crash = Map::from_iter([("instruction".to_owned(), Value::from("crash"))]);
    assert!(core.command("workspace.start", crash).await.is_err());
    assert_eq!(next_calls(&mut seen, 1).await, [CoreCall::Lost]);
    core.wake();
    let again = next_calls(&mut seen, 2).await;
    assert!(again.contains(&pushed()), "{again:?}");
    assert_eq!(collected(&reports, "deliveries.watch").len(), 2);
    for path in [reports, starts] {
        let _ = std::fs::remove_file(path);
    }
}

#[tokio::test]
async fn says_that_the_owner_stopped_an_agent_without_a_turn_before_the_owners_next_message() {
    let reports = scratch("stopped");
    let core = reporting("calling", &reports);
    let _seen = calls(&core);
    core.command("workspace.list", none()).await.unwrap();
    let mut decoder = core.decoder(&Launch {
        session_id: "ses_stopped".to_owned(),
        workspace_id: "wsp_1".to_owned(),
        mode: ConversationMode::Native,
        program: "/opt/claude".to_owned(),
        arguments: Vec::new(),
        environment: Vec::new(),
        working_directory: std::env::temp_dir(),
        provider: "claude".to_owned(),
        initial_input: None,
        initial_images: Vec::new(),
        environment_remove: Vec::new(),
        transcript: false,
    });
    let (bytes, _) = decoder.interrupt().await.unwrap();
    assert!(bytes.is_empty(), "no turn runs");
    decoder.send("go on").await;
    let lines = std::fs::read_to_string(&reports).unwrap();
    let stopped = lines.find("\"kind\":\"session.stopped\"");
    assert!(lines.contains("ses_stopped"));
    assert!(stopped.is_some() && stopped < lines.find("\"kind\":\"decoder.send\""));
    let _ = std::fs::remove_file(&reports);
}
