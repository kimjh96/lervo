//! The turns a resident core sends on its own, and what it is told of them, against a stand-in
//! resident process.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use lervo_core_link::CoreLink;
use lervo_session_core::ports::{
    ConversationMode, ConversationNotice, Core, CoreCall, Launch, OwnerMessage, RoomDelivery,
    Running, StopHeard, StreamDecoder, TurnOutcome, TurnReport,
};
use lervo_session_core::transcript::NoticeValue;
use serde_json::{Map, Value, json};

/// The stand-in of `release` that collects the requests it receives in `reports`.
fn reporting(release: &str, reports: &std::path::Path) -> CoreLink {
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    CoreLink::new(
        path,
        vec![release.to_owned(), reports.display().to_string()],
    )
    .unwrap()
}

fn report(id: &str, session: Option<&str>, outcome: TurnOutcome) -> TurnReport {
    TurnReport {
        id: id.to_owned(),
        session: session.map(str::to_owned),
        outcome,
    }
}

fn none() -> Map<String, Value> {
    Map::new()
}

/// What `core` says about delivered turns from now on.
fn calls(core: &CoreLink) -> tokio::sync::mpsc::UnboundedReceiver<CoreCall> {
    let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
    core.report_calls(
        Box::new(move |call| {
            let _ = sender.send(call);
        }),
        Box::new(|| Running {
            turns: vec!["ses_b".to_owned(), "ses_a".to_owned()],
            unknown: vec!["ses_terminal".to_owned()],
            ..Running::default()
        }),
    );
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
    let seen = next_calls(&mut seen, 3).await;
    for call in [CoreCall::Reached, CoreCall::Watching, pushed()] {
        assert!(seen.contains(&call), "{seen:?}");
    }
    core.command("workspace.list", none()).await.unwrap();
    let asked = collected(&reports, "turns.watch");
    assert_eq!(asked.len(), 1, "once per process");
    assert!(
        asked[0].contains(r#""running":["ses_a","ses_b"]"#)
            && asked[0].contains(r#""unknown":["ses_terminal"]"#),
        "{asked:?}"
    );
    let _ = std::fs::remove_file(&reports);
}

#[tokio::test]
async fn asks_a_core_that_starts_no_turns_for_none_and_reports_nothing_to_it() {
    for release in ["current", "uncalling"] {
        let reports = scratch(release);
        let core = reporting(release, &reports);
        let mut seen = calls(&core);
        core.command("workspace.list", none()).await.unwrap();
        // It still says that the core answers, for the turns an earlier outage left waiting.
        assert_eq!(next_calls(&mut seen, 1).await, [CoreCall::Reached]);
        // A core that advertises turns and refuses the watch has answered by now.
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let asked = collected(&reports, "turns.watch").len();
        assert_eq!(asked, usize::from(release == "uncalling"));
        let written = report("wrk_1", Some("ses_1"), TurnOutcome::Written);
        assert!(!core.report_turn(&written).await, "{release}");
        assert!(
            !core.takes_returns(),
            "{release} would lose a turn it got back"
        );
        assert_eq!(collected(&reports, "turns.report"), Vec::<String>::new());
        core.command("workspace.list", none()).await.unwrap();
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn reports_what_became_of_each_turn() {
    let reports = scratch("reports");
    let core = reporting("calling", &reports);
    let mut seen = calls(&core);
    core.command("workspace.list", none()).await.unwrap();
    next_calls(&mut seen, 3).await;
    assert!(core.takes_returns());
    let returned = |code: &str| TurnOutcome::Returned(code.to_owned());
    for told in [
        report("wrk_1", Some("ses_1"), TurnOutcome::Written),
        report("wrk_2", None, returned("session_ended")),
        report("wrk_3", None, TurnOutcome::Unknown("cut_off".to_owned())),
        report("msg_1", Some("ses_1"), returned("message_not_written")),
    ] {
        assert!(core.report_turn(&told).await);
    }
    let told: Vec<Value> = collected(&reports, "turns.report")
        .iter()
        .map(|line| {
            let mut report: Value = serde_json::from_str(line).unwrap();
            report.as_object_mut().unwrap().remove("id");
            report
        })
        .collect();
    let of = |rest: Value| {
        let mut report = json!({"kind": "turns.report"});
        let fields = report.as_object_mut().unwrap();
        fields.extend(rest.as_object().unwrap().clone());
        report
    };
    assert_eq!(
        told,
        [
            of(json!({"deliveryId": "wrk_1", "outcome": "written", "sessionId": "ses_1"})),
            of(json!({"deliveryId": "wrk_2", "outcome": "returned", "code": "session_ended"})),
            of(json!({"deliveryId": "wrk_3", "outcome": "unknown", "code": "cut_off"})),
            of(
                json!({"deliveryId": "msg_1", "outcome": "returned", "code": "message_not_written", "sessionId": "ses_1"})
            ),
        ]
    );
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
    assert_eq!(next_calls(&mut seen, 3).await.len(), 3);
    // The process ends. Nothing asks the core for anything after that.
    let crash = Map::from_iter([("instruction".to_owned(), Value::from("crash"))]);
    assert!(core.command("workspace.start", crash).await.is_err());
    assert_eq!(next_calls(&mut seen, 1).await, [CoreCall::Lost]);
    core.wake();
    let again = next_calls(&mut seen, 3).await;
    assert!(again.contains(&pushed()), "{again:?}");
    assert_eq!(collected(&reports, "turns.watch").len(), 2);
    for path in [reports, starts] {
        let _ = std::fs::remove_file(path);
    }
}

/// The launch of a session the stand-in knows nothing of.
fn launch(session: &str) -> Launch {
    Launch {
        session_id: session.to_owned(),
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
        continues: None,
    }
}

#[tokio::test]
async fn tells_the_core_of_the_owners_stop_before_the_owners_next_message() {
    for (release, saved, heard) in [
        ("calling", StopHeard::Saved, 1),
        ("unsaving", StopHeard::Held, 1),
        ("current", StopHeard::Saved, 0),
    ] {
        let reports = scratch(&format!("stopped-{release}"));
        let core = reporting(release, &reports);
        let mut seen = calls(&core);
        core.command("workspace.list", none()).await.unwrap();
        next_calls(&mut seen, if heard == 1 { 3 } else { 1 }).await;
        // No turn runs, and no decoder was ever opened. The first poll sends it, so it comes
        // before what the owner writes next even while the core takes long to answer.
        let mut decoder = core.decoder(&launch("ses_stopped"));
        let mut telling = Box::pin(core.owner_stopped("ses_stopped"));
        tokio::select! {
            biased;
            _ = &mut telling => {}
            () = std::future::ready(()) => {}
        }
        decoder.send("go on").await;
        if heard == 1 {
            assert_eq!(telling.await, saved, "{release}");
        }
        let told = collected(&reports, "session.stopped");
        assert_eq!(told.len(), heard, "{release}");
        assert!(told.iter().all(|line| line.contains("ses_stopped")));
        if heard == 1 {
            let lines = std::fs::read_to_string(&reports).unwrap();
            assert!(lines.find("session.stopped") < lines.find("decoder.send"));
        }
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn tells_the_next_core_of_an_unsaved_stop_before_it_asks_for_turns() {
    for (release, saved) in [("calling", true), ("unsaving", false)] {
        let reports = scratch(&format!("unsaved-{release}"));
        let core = reporting(release, &reports);
        let (sender, mut seen) = tokio::sync::mpsc::unbounded_channel();
        core.report_calls(
            Box::new(move |call| {
                let _ = sender.send(call);
            }),
            Box::new(|| Running {
                unsaved_stops: vec!["ses_stopped".to_owned()],
                ..Running::default()
            }),
        );
        core.wake();
        let seen = next_calls(&mut seen, if saved { 4 } else { 3 }).await;
        let stop = CoreCall::StopSaved("ses_stopped".to_owned());
        assert_eq!(seen.contains(&stop), saved, "{seen:?}");
        let lines = std::fs::read_to_string(&reports).unwrap();
        let (stopped, watch) = (lines.find("session.stopped"), lines.find("turns.watch"));
        assert!(stopped.is_some() && stopped < watch, "{lines}");
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn starts_no_turn_between_making_the_lists_and_sending_them() {
    // The core handles what arrives in order. A turn it heard of before the lists and that the
    // lists leave out looks cut off, and it would start that turn again.
    let reports = scratch("gate");
    let core = reporting("calling", &reports);
    let runs = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (sender, mut seen) = tokio::sync::mpsc::unbounded_channel();
    let running = std::sync::Arc::clone(&runs);
    let (listed, lists) = std::sync::mpsc::channel();
    core.report_calls(
        Box::new(move |call| {
            let _ = sender.send(call);
        }),
        Box::new(move || {
            let turns = if running.load(std::sync::atomic::Ordering::SeqCst) {
                vec!["ses_turn".to_owned()]
            } else {
                Vec::new()
            };
            let _ = listed.send(());
            // Long enough for a message to be sent behind the lists' back.
            std::thread::sleep(std::time::Duration::from_millis(400));
            Running {
                turns,
                ..Running::default()
            }
        }),
    );
    let mut decoder = core.decoder(&launch("ses_turn"));
    core.command("workspace.list", none()).await.unwrap();
    let turn = tokio::spawn(async move {
        tokio::task::spawn_blocking(move || lists.recv().unwrap())
            .await
            .unwrap();
        runs.store(true, std::sync::atomic::Ordering::SeqCst);
        decoder.send("go on").await
    });
    next_calls(&mut seen, 3).await;
    turn.await.unwrap();
    let lines = std::fs::read_to_string(&reports).unwrap();
    let watch = lines.find(r#""kind":"turns.watch""#).unwrap();
    let send = lines.find(r#""kind":"decoder.send""#).unwrap();
    assert!(watch < send, "{lines}");
    let _ = std::fs::remove_file(&reports);
}

#[tokio::test]
async fn gives_the_bytes_that_stop_a_turn_and_keeps_them_while_no_core_runs() {
    for (release, bytes) in [("calling", Some(b"stop now\n".to_vec())), ("current", None)] {
        let reports = scratch(&format!("stop-input-{release}"));
        let core = reporting(release, &reports);
        core.command("workspace.list", none()).await.unwrap();
        let mut decoder = core.decoder(&launch("ses_bytes"));
        assert_eq!(decoder.stop_input(), None, "never opened");
        decoder.send("hi").await;
        assert_eq!(decoder.stop_input(), bytes, "{release}");
        let crash = Map::from_iter([("instruction".to_owned(), Value::from("crash"))]);
        assert!(core.command("workspace.start", crash).await.is_err());
        assert_eq!(decoder.stop_input(), bytes, "{release}");
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn sends_messages_while_a_core_answers_for_no_stop() {
    let reports = scratch("mute-stops");
    let core = reporting("mutestops", &reports);
    core.report_calls(
        Box::new(|_| {}),
        Box::new(|| Running {
            unsaved_stops: (0..5).map(|stop| format!("ses_{stop}")).collect(),
            ..Running::default()
        }),
    );
    core.command("workspace.list", none()).await.unwrap();
    for _ in 0..100 {
        if collected(&reports, "session.stopped").len() == 5 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let mut decoder = core.decoder(&launch("ses_message"));
    let sent = tokio::time::timeout(std::time::Duration::from_secs(2), decoder.send("hi")).await;
    assert!(!sent.expect("it waits for no stop").0.is_empty());
    let lines = std::fs::read_to_string(&reports).unwrap();
    let watch = lines.find("turns.watch").unwrap();
    assert!(lines.rfind("session.stopped").unwrap() < watch, "{lines}");
    let _ = std::fs::remove_file(&reports);
}

#[tokio::test]
async fn says_that_nobody_saved_a_stop_when_no_core_was_reached() {
    let core = reporting("calling", &scratch("unreached"));
    assert_eq!(core.owner_stopped("ses_1").await, StopHeard::Nothing);
}

#[tokio::test]
async fn says_that_the_core_could_not_be_reached_after_its_last_try() {
    let core = CoreLink::new("/nonexistent/lervo".to_owned(), Vec::new()).unwrap();
    let mut seen = calls(&core);
    core.wake();
    assert_eq!(
        next_calls(&mut seen, 1).await,
        [CoreCall::Unreachable(Some("core_program_not_found"))]
    );
}

#[tokio::test]
async fn numbers_the_owners_messages_for_a_core_that_reads_the_numbers() {
    let number = "msg_0123456789abcdef01234567";
    for (release, numbers, extras) in [
        ("numbering", true, true),
        ("numbers", true, false),
        ("calling", false, false),
    ] {
        let reports = scratch(&format!("numbers-{release}"));
        let core = reporting(release, &reports);
        let mut seen = calls(&core);
        core.command("workspace.list", none()).await.unwrap();
        next_calls(&mut seen, 3).await;
        let mut decoder = core.decoder(&launch("ses_numbers"));
        let message = OwnerMessage {
            id: number.to_owned(),
            pressed_at_ms: 1_796_000_000_000,
        };
        let sent = decoder.send_message("go on", &[], &message).await.unwrap();
        assert!(!sent.0.is_empty());
        // So does the owner's answer to a question. This stand-in answers none, and says so.
        let answers = std::collections::BTreeMap::new();
        let _ = decoder.answer("req_1", &answers, number).await;
        let _ = numbers;
        // Neither a turn the core starts nor any other text carries a number.
        decoder.send_delivery("a turn", "wrk_1").await;
        decoder.send("nobody wrote this").await;
        let told: Vec<Value> = collected(&reports, "decoder.send")
            .iter()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let numbered: Vec<_> = told.iter().map(|send| send.get("messageId")).collect();
        let expected = numbers.then(|| json!(number));
        assert_eq!(numbered, [expected.as_ref(), None, None], "{release}");
        let pressed = extras.then(|| json!(1_796_000_000_000_u64));
        assert_eq!(told[0].get("pressedAtMs"), pressed.as_ref(), "{release}");
        assert_eq!(told[1]["deliveryId"], "wrk_1");
        let watch = collected(&reports, "turns.watch");
        assert_eq!(
            watch[0].contains(r#""messageIds":true"#),
            numbers,
            "{watch:?}"
        );
        assert_eq!(watch[0].contains(r#""notices":true"#), extras, "{watch:?}");
        // The core advertises `core.work_next`, and the watch still never asks for its line.
        assert!(!watch[0].contains("nextSteps"), "{watch:?}");
        let answered = collected(&reports, "decoder.answer");
        assert_eq!(answered.len(), usize::from(extras), "{release}");
        assert!(answered.iter().all(|line| line.contains(number)));
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn tells_the_next_core_of_the_owners_messages_before_it_asks_for_turns() {
    for (release, told) in [("numbering", 1), ("calling", 0)] {
        let reports = scratch(&format!("messages-{release}"));
        let core = reporting(release, &reports);
        let (sender, mut seen) = tokio::sync::mpsc::unbounded_channel();
        core.report_calls(
            Box::new(move |call| {
                let _ = sender.send(call);
            }),
            Box::new(|| Running {
                messages: vec![report(
                    "msg_1",
                    Some("ses_1"),
                    TurnOutcome::Returned("message_not_written".to_owned()),
                )],
                ..Running::default()
            }),
        );
        core.wake();
        // That core also says a line.
        let seen = next_calls(&mut seen, 3 + 2 * told).await;
        let heard = CoreCall::Reported("msg_1".to_owned());
        let at = |call: &CoreCall| seen.iter().position(|seen| seen == call);
        assert_eq!(at(&heard).is_some(), told == 1, "{seen:?}");
        assert!(
            told == 0 || at(&heard) < at(&CoreCall::Watching),
            "{seen:?}"
        );
        let lines = std::fs::read_to_string(&reports).unwrap();
        assert_eq!(collected(&reports, "turns.report").len(), told);
        if told == 1 {
            assert!(
                lines.find("turns.report") < lines.find("turns.watch"),
                "{lines}"
            );
        }
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn passes_on_the_lines_the_core_says_at_once() {
    let reports = scratch("notices");
    let core = reporting("numbering", &reports);
    let mut seen = calls(&core);
    core.wake();
    let seen = next_calls(&mut seen, 4).await;
    let notice = CoreCall::Notice(ConversationNotice {
        session: "ses_said".to_owned(),
        code: "work_stop_unsaved".to_owned(),
        parameters: std::collections::BTreeMap::from([(
            "reason".to_owned(),
            NoticeValue::Text("busy".to_owned()),
        )]),
        created_at_ms: 7,
    });
    assert!(seen.contains(&notice), "{seen:?}");
    let _ = std::fs::remove_file(&reports);
}

#[tokio::test]
async fn reads_a_whole_message_from_a_core_that_keeps_it() {
    for release in ["numbering", "calling"] {
        let reports = scratch(&format!("read-{release}"));
        let core = reporting(release, &reports);
        core.command("workspace.list", none()).await.unwrap();
        let read = core.read_message("msg_0123456789abcdef01234567").await;
        if release == "calling" {
            assert_eq!(read.unwrap_err().reason, Some("command_unsupported"));
            continue;
        }
        assert_eq!(read.unwrap(), "The whole message.");
        let unknown = core.read_message("msg_ffffffffffffffffffffffff").await;
        assert_eq!(
            unknown.unwrap_err().core_code.as_deref(),
            Some("message_unknown")
        );
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn fails_a_message_the_core_cannot_be_reached_for() {
    let core = CoreLink::new("/nonexistent/lervo".to_owned(), Vec::new()).unwrap();
    let mut decoder = core.decoder(&launch("ses_gone"));
    let message = OwnerMessage {
        id: "msg_0123456789abcdef01234567".to_owned(),
        pressed_at_ms: 1,
    };
    let sent = decoder.send_message("go on", &[], &message);
    assert!(sent.await.is_err(), "so the owner gets the words back");
}
