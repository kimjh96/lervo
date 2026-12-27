//! The core-link adapter against a stand-in resident process.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

mod held_answer;
mod programs;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use held_answer::while_slow_waits;
use lervo_core_link::CoreLink;
use lervo_session_core::ports::{
    CommandOutgrew, ConversationMode, Core, CoreCall, CoreReport, Decoded, DeliveredTurn,
    FailureCode, ListChange, Running, StreamDecoder, TranscriptMark,
};
use lervo_session_core::signals::{BackgroundCounts, BackgroundKind, BackgroundTask, TurnActivity};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input, NoticeValue, PeerOrigin};
use programs::{install, install_stand_in};
use serde_json::{Map, Value, json};

fn core(program: &str) -> CoreLink {
    release(program, "current")
}

/// The stand-in resident process of one release: "current", "older", or "invalid".
fn release(program: &str, release: &str) -> CoreLink {
    let path = format!("{}/tests/{program}", env!("CARGO_MANIFEST_DIR"));
    CoreLink::new(path, vec![release.to_owned()]).unwrap()
}

/// The stand-in of `release` that collects the `session.exited` reports it receives in `reports`.
fn reporting(release: &str, reports: &std::path::Path) -> CoreLink {
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    CoreLink::new(
        path,
        vec![release.to_owned(), reports.display().to_string()],
    )
    .unwrap()
}

/// The session the stand-in's launches name.
const SESSION: &str = "0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c";

fn none() -> Map<String, Value> {
    Map::new()
}

fn arguments(instruction: &str) -> Map<String, Value> {
    let Value::Object(map) = json!({"instruction": instruction, "repository": "prj_1"}) else {
        unreachable!()
    };
    map
}

/// The bytes and what to show of a delivered turn the core answered for.
fn encoded(turn: DeliveredTurn) -> (Vec<u8>, Vec<Decoded>) {
    match turn {
        DeliveredTurn::Encoded(bytes, shown) => (bytes, shown),
        other => panic!("expected an encoded turn, got {other:?}"),
    }
}

#[tokio::test]
async fn runs_commands_and_maps_their_launches_and_failures() {
    let core = core("fake-resident.sh");
    let outcome = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap();
    let launch = outcome.launch.unwrap();
    assert_eq!(launch.mode, ConversationMode::Native);
    assert_eq!(launch.provider, "claude");
    assert_eq!(launch.initial_input.as_deref(), Some("Fix it."));
    assert_eq!(
        launch.environment,
        vec![("LERVO_TEST".to_owned(), "1".to_owned())]
    );
    assert_eq!(outcome.result.get("workspaceId"), Some(&json!("wsp_1")));

    let failure = core
        .command("workspace.start", arguments("fail"))
        .await
        .unwrap_err();
    assert_eq!(failure.code, FailureCode::WorkspaceStartFailed);
    assert_eq!(failure.stage.as_deref(), Some("workstream"));
    let missing = core.open("wsp_2", None, Vec::new()).await.unwrap_err();
    assert_eq!(missing.code, FailureCode::WorkspaceNotFound);
}

#[tokio::test]
async fn decodes_through_the_resident_process() {
    let core = core("fake-resident.sh");
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut decoder = core.decoder(&launch);
    let (input, shown) = decoder.send("hi").await;
    assert_eq!(input, b"hi\n");
    assert!(matches!(
        shown[..],
        [
            Decoded::Conversation(Input::Item { .. }),
            Decoded::Status(SessionEvent::TurnStarted)
        ]
    ));
    let decoded = decoder.output(b"{\"type\":\"result\"}\n").await;
    assert_eq!(decoded.last(), Some(&Decoded::Conversation(Input::Finish)));
}

#[tokio::test]
async fn reads_transcript_pages_through_the_resident_process() {
    let core = core("fake-resident.sh");
    let first = core.transcript("wsp_1", None, None, 0, 500).await.unwrap();
    assert!(!first.complete);
    assert_eq!(
        first.items,
        [Input::Item {
            content: Content::UserMessage {
                text: "from the terminal".to_owned(),
                images: None,
            },
            created_at_ms: 5,
        }]
    );
    let last = core.transcript("wsp_1", None, None, 1, 500).await.unwrap();
    assert!(last.complete && last.items.is_empty());
}

/// The user message a stand-in transcript page holds.
fn user_message(text: &str, created_at_ms: u64) -> Input {
    Input::Item {
        content: Content::UserMessage {
            text: text.to_owned(),
            images: None,
        },
        created_at_ms,
    }
}

#[tokio::test]
async fn resumes_a_transcript_read_only_of_a_process_that_advertised_it() {
    // ADR-0824: a process that advertised `transcript.resume` hears `resume` and `after`, and
    // its pages carry the mark or a lost one.
    let reports = std::env::temp_dir().join(format!(
        "lervo-transcript-resume-{}.log",
        std::process::id()
    ));
    let _ = std::fs::remove_file(&reports);
    let core = reporting("resumes", &reports);
    core.command("workspace.list", none()).await.unwrap();
    let whole = core.transcript("wsp_1", None, None, 0, 500).await.unwrap();
    assert_eq!(whole.items, [user_message("from the terminal", 5)]);
    assert_eq!(
        whole.resume,
        Some(TranscriptMark {
            after: "m1".to_owned(),
            settled: 1
        })
    );
    let resumed = core
        .transcript("wsp_1", None, Some("m1"), 0, 500)
        .await
        .unwrap();
    assert_eq!(resumed.items, [user_message("after the mark", 6)]);
    assert_eq!(resumed.resume.map(|mark| mark.settled), Some(0));
    assert!(!resumed.after_lost);
    let lost = core
        .transcript("wsp_1", None, Some("gone"), 0, 500)
        .await
        .unwrap();
    assert!(lost.after_lost && lost.complete && lost.items.is_empty());
    let asked = collected(&reports, "transcript.read");
    assert_eq!(asked.len(), 3);
    assert!(asked.iter().all(|request| request["resume"] == json!(true)));
    assert_eq!(asked[0].get("after"), None);
    assert_eq!(asked[1]["after"], json!("m1"));

    // Any other process never hears either: a read from a mark is lost without asking it.
    let _ = std::fs::remove_file(&reports);
    let core = reporting("origins", &reports);
    core.command("workspace.list", none()).await.unwrap();
    let whole = core.transcript("wsp_1", None, None, 0, 500).await.unwrap();
    assert_eq!(whole.resume, None);
    let lost = core
        .transcript("wsp_1", None, Some("m1"), 0, 500)
        .await
        .unwrap();
    assert!(lost.after_lost && lost.items.is_empty());
    let asked = collected(&reports, "transcript.read");
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].get("resume"), None);
    let _ = std::fs::remove_file(&reports);
}

#[tokio::test]
async fn reads_where_a_crossed_turn_came_from_and_again_after_the_process_ends() {
    let core = release("fake-resident.sh", "origins");
    let crossed = || Input::Item {
        content: Content::PeerMessage {
            from: "Yuna".to_owned(),
            text: "Ship it.".to_owned(),
            origin: Some(PeerOrigin {
                workspace_id: "wsp_room".to_owned(),
                relation: None,
            }),
            from_agent_id: None,
        },
        created_at_ms: 5,
    };
    // A conversation reads its transcript before any list, so the read itself learns what the
    // process advertises.
    let page = core.transcript("wsp_1", None, None, 0, 500).await.unwrap();
    assert_eq!(page.items, [crossed()]);
    core.command("workspace.list", none()).await.unwrap();
    // The process that advertised `decoder.peer_origin` ends; the record still names it until the
    // next process answers a workspace list, and the read must not stay pinned to the ended one.
    let crashed = core
        .command("workspace.start", arguments("crash"))
        .await
        .unwrap_err();
    assert_eq!(crashed.code, FailureCode::ApplicationUnavailable);
    let again = core.transcript("wsp_1", None, None, 0, 500).await.unwrap();
    assert_eq!(again.items, [crossed()]);
}

#[tokio::test]
async fn reads_who_sent_a_delivered_turn_only_of_a_process_that_advertised_it() {
    // pli_79b5ffe8: the sender comes from the core's record of the delivery, and only a process
    // that advertised `decoder.peer_sender` hears `peerSender`; any other would end the link.
    for (name, sender) in [("senders", Some("agt_yuna")), ("origins", None)] {
        let core = release("fake-resident.sh", name);
        let page = core.transcript("wsp_1", None, None, 0, 500).await.unwrap();
        let [
            Input::Item {
                content: Content::PeerMessage { from_agent_id, .. },
                ..
            },
        ] = page.items.as_slice()
        else {
            panic!("{name}: expected one peer message");
        };
        assert_eq!(from_agent_id.as_deref(), sender, "{name}");
    }
}

#[tokio::test]
async fn asks_who_sent_a_delivered_turn_only_of_a_process_that_advertised_it() {
    for (release, asks) in [("senders", true), ("origins", false)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-decoder-senders-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        core.command("workspace.list", none()).await.unwrap();
        let launch = core
            .command("workspace.start", arguments("go"))
            .await
            .unwrap()
            .launch
            .unwrap();
        let mut decoder = core.decoder(&launch);
        decoder.send("hi").await;
        let opened = collected(&reports, "decoder.open");
        assert_eq!(opened[0]["peerOrigin"], json!(true), "{release}");
        let expected = if asks { json!(true) } else { Value::Null };
        assert_eq!(opened[0]["peerSender"], expected, "{release}");
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn asks_for_held_answers_only_of_a_process_that_advertised_it() {
    // ADR-0985: any other process would end the link on the unknown field.
    for (release, asks) in [("holds", true), ("origins", false)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-held-answers-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        core.command("workspace.list", none()).await.unwrap();
        let launch = core
            .command("workspace.start", arguments("go"))
            .await
            .unwrap()
            .launch
            .unwrap();
        core.decoder(&launch).send("hi").await;
        let page = core.transcript("wsp_1", None, None, 0, 500).await.unwrap();
        assert_eq!(page.items.len(), if asks { 2 } else { 1 }, "{release}");
        let expected = if asks { json!(true) } else { Value::Null };
        for request in ["decoder.open", "transcript.read"] {
            let sent = collected(&reports, request);
            assert_eq!(sent[0]["heldAnswers"], expected, "{release} {request}");
        }
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn starts_the_resident_process_again_after_it_exits() {
    let core = core("fake-resident.sh");
    let crashed = core
        .command("workspace.start", arguments("crash"))
        .await
        .unwrap_err();
    assert_eq!(crashed.code, FailureCode::ApplicationUnavailable);
    assert!(
        core.command("workspace.start", arguments("go"))
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn reports_a_missing_resident_process_without_failing_the_session() {
    let core = core("missing-resident");
    let failure = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap_err();
    assert_eq!(failure.code, FailureCode::ApplicationUnavailable);
    let launch = lervo_session_core::ports::Launch {
        session_id: "s".to_owned(),
        workspace_id: "w".to_owned(),
        mode: ConversationMode::Native,
        provider: "claude".to_owned(),
        program: "/opt/claude".to_owned(),
        arguments: Vec::new(),
        environment: Vec::new(),
        working_directory: std::env::temp_dir(),
        initial_input: None,
        initial_images: Vec::new(),
        environment_remove: Vec::new(),
        transcript: false,
        continues: None,
    };
    let (input, shown) = core.decoder(&launch).send("hi").await;
    assert!(input.is_empty());
    assert!(
        matches!(&shown[..], [Decoded::Conversation(Input::Item { content: Content::LervoNotice { code, .. }, .. })] if code == "core_link_unavailable")
    );
}

#[tokio::test]
async fn sends_a_newer_command_only_to_a_process_that_advertised_it() {
    // Nothing asked for a workspace list yet, so the link asks the process itself first.
    let core = core("fake-resident.sh");
    let providers = core.command("provider.list", none()).await.unwrap();
    assert_eq!(
        providers.result.get("defaultProvider"),
        Some(&json!("claude"))
    );

    let unknown = core.command("workspace.delete", none()).await.unwrap_err();
    assert_eq!(unknown.reason, Some("command_unsupported"));
}

#[tokio::test]
async fn keeps_newer_commands_from_an_older_process() {
    let core = release("fake-resident.sh", "older");
    core.command("workspace.list", none()).await.unwrap();
    let refused = core.command("provider.list", none()).await.unwrap_err();
    assert_eq!(refused.reason, Some("command_unsupported"));
    // The process never received the command, so it still answers.
    assert!(core.command("workspace.list", none()).await.is_ok());
}

#[tokio::test]
async fn sends_a_command_named_later_and_hands_on_one_list_of_names() {
    let core = release("fake-resident.sh", "later");
    let list = core.command("workspace.list", none()).await.unwrap().result;
    assert_eq!(list["commands"], json!(["session.exited", "provider.list"]));
    assert!(!list.contains_key("laterCommands"));
    assert!(core.command("provider.list", none()).await.is_ok());
}

#[tokio::test]
async fn learns_a_command_named_later_before_any_list_was_asked_for() {
    let core = release("fake-resident.sh", "later");
    assert!(core.command("provider.list", none()).await.is_ok());
}

#[tokio::test]
async fn rejects_a_result_that_breaks_its_schema() {
    let core = release("fake-resident.sh", "invalid");
    core.command("workspace.list", none()).await.unwrap();
    let rejected = core.command("provider.list", none()).await.unwrap_err();
    assert_eq!(rejected.code, FailureCode::ApplicationFailed);
    assert_eq!(rejected.reason, Some("result_invalid"));
}

#[tokio::test]
async fn reports_an_exit_only_to_a_process_that_advertised_it() {
    // The first exit comes before any workspace list, as when a session taken over in place ends
    // before the new program reached a core: the process is asked first, and the exit is not lost.
    for (release, expected) in [("current", 2), ("older", 0)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-exit-reports-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        core.session_exited(
            "0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c",
            Some(137),
            None,
            None,
        )
        .await;
        core.command("workspace.list", none()).await.unwrap();
        core.session_exited(
            "0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c",
            Some(137),
            None,
            None,
        )
        .await;
        let received = std::fs::read_to_string(&reports).unwrap_or_default();
        let lines: Vec<&str> = received.lines().collect();
        assert_eq!(lines.len(), expected, "{release}: {received}");
        if let Some(line) = lines.first() {
            let report: Value = serde_json::from_str(line).unwrap();
            assert_eq!(report["kind"], "session.exited");
            assert_eq!(report["exitCode"], 137);
        }
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn says_that_no_core_took_an_exit() {
    let core = CoreLink::new("/nonexistent/lervo".to_owned(), Vec::new()).unwrap();
    let reported = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let kept = std::sync::Arc::clone(&reported);
    core.report_to(std::sync::Arc::new(move |report| {
        kept.lock().unwrap().push(report);
    }));
    core.session_exited(SESSION, Some(0), None, None).await;
    let unreported = CoreReport::SessionExitUnreported {
        session_id: SESSION.to_owned(),
        cause: "advertisement_unknown",
    };
    assert!(reported.lock().unwrap().contains(&unreported));
}

#[tokio::test]
async fn hands_a_command_that_outgrew_to_a_process_that_takes_it_and_logs_it_otherwise() {
    let outgrew = CommandOutgrew {
        session_id: SESSION.to_owned(),
        program: "Python".to_owned(),
        bytes: 13_000_000_000,
        limit_bytes: 12_884_901_888,
        ended: true,
    };
    for (release, cause) in [
        ("outgrown", None),
        ("current", Some("core_takes_no_report")),
    ] {
        let name = format!("lervo-command-outgrew-{release}-{}.log", std::process::id());
        let reports = std::env::temp_dir().join(name);
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        let logged = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let kept = std::sync::Arc::clone(&logged);
        core.report_to(std::sync::Arc::new(move |report| {
            kept.lock().unwrap().push(report);
        }));
        core.command_outgrew(&outgrew).await;
        let taken = collected(&reports, "session.command_outgrew");
        let unreported = cause.map(|cause| CoreReport::CommandOutgrewUnreported {
            session_id: SESSION.to_owned(),
            cause,
        });
        assert_eq!(taken.len(), usize::from(cause.is_none()), "{release}");
        if let Some(report) = taken.first() {
            assert_eq!(report["program"], "Python");
            assert_eq!(report["bytes"], 13_000_000_000_u64);
            assert_eq!(report["limitBytes"], 12_884_901_888_u64);
            assert_eq!(report["ended"], true);
        }
        let logged = logged.lock().unwrap();
        let of_command =
            |report: &&CoreReport| matches!(report, CoreReport::CommandOutgrewUnreported { .. });
        assert_eq!(logged.iter().find(of_command), unreported.as_ref());
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn closes_an_ended_sessions_decoder_and_names_it_only_where_a_process_advertised_each() {
    // Closing and naming are advertised apart: `room.interrupted` and `session.decoder`.
    for (release, closes, named) in [
        ("current", false, false),
        ("naming", false, true),
        ("closing", true, true),
    ] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-decoder-close-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        core.command("workspace.list", none()).await.unwrap();
        let launch = core
            .command("workspace.start", arguments("go"))
            .await
            .unwrap()
            .launch
            .unwrap();
        // A decoder the core never opened has nothing to close and no ID to report.
        assert_eq!(core.decoder(&launch).close().await, None);
        assert!(collected(&reports, "decoder.close").is_empty());

        let mut decoder = core.decoder(&launch);
        decoder.send("hi").await;
        let opened = collected(&reports, "decoder.open");
        let decoder_id = opened[0]["decoderId"].as_str().unwrap().to_owned();
        // The decoder answers its ID whether or not its process hears the close. A process
        // that did not advertise `room.interrupted` hears none: it would send an interrupted
        // turn's last message as the turn's answer. Closing twice sends one request.
        assert_eq!(decoder.close().await.as_deref(), Some(decoder_id.as_str()));
        assert_eq!(decoder.close().await.as_deref(), Some(decoder_id.as_str()));
        let closed = collected(&reports, "decoder.close");
        assert_eq!(closed.len(), usize::from(closes), "{release}");
        if let Some(close) = closed.first() {
            assert_eq!(close["decoderId"], decoder_id.as_str());
        }

        core.session_exited(&launch.session_id, Some(0), Some(&decoder_id), None)
            .await;
        let exits = collected(&reports, "session.exited");
        assert_eq!(exits.len(), 1, "{release}");
        let expected = if named {
            json!(decoder_id)
        } else {
            Value::Null
        };
        assert_eq!(exits[0]["decoderId"], expected, "{release}");
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn names_the_session_on_decoder_open_only_to_a_process_that_advertised_it() {
    for (release, named) in [("current", true), ("older", false)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-decoder-opens-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        core.command("workspace.list", none()).await.unwrap();
        let launch = lervo_session_core::ports::Launch {
            session_id: "0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c".to_owned(),
            workspace_id: "wsp_1".to_owned(),
            mode: ConversationMode::Native,
            provider: "claude".to_owned(),
            program: "/opt/claude".to_owned(),
            arguments: Vec::new(),
            environment: Vec::new(),
            working_directory: std::env::temp_dir(),
            initial_input: None,
            initial_images: Vec::new(),
            environment_remove: Vec::new(),
            transcript: false,
            continues: None,
        };
        let (input, _) = core.decoder(&launch).send("hi").await;
        assert!(!input.is_empty(), "{release}: the decoder did not open");
        let received = std::fs::read_to_string(&reports).unwrap_or_default();
        let opened: Value = serde_json::from_str(received.lines().next().unwrap()).unwrap();
        assert_eq!(opened["kind"], "decoder.open");
        assert_eq!(
            opened.get("sessionId").is_some(),
            named,
            "{release}: {received}"
        );
        if named {
            assert_eq!(opened["sessionId"], launch.session_id.as_str());
        }
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn stops_a_turn_only_through_a_process_that_advertised_it() {
    for (release, supported) in [("current", true), ("older", false)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-decoder-interrupts-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        core.command("workspace.list", none()).await.unwrap();
        let launch = core
            .command("workspace.start", arguments("go"))
            .await
            .unwrap()
            .launch
            .unwrap();
        let mut decoder = core.decoder(&launch);
        // Before a turn there is nothing to stop, and nothing is asked.
        let idle = decoder.interrupt().await;
        assert_eq!(idle.is_ok(), supported, "{release}: {idle:?}");
        if let Ok((bytes, decoded)) = idle {
            assert!(bytes.is_empty() && decoded.is_empty());
        }
        let (input, _) = decoder.send("hi").await;
        assert_eq!(input, b"hi\n");
        match decoder.interrupt().await {
            Ok((bytes, _)) => {
                assert!(
                    supported,
                    "{release}: an older process heard decoder.interrupt"
                );
                assert_eq!(bytes, b"stop\n");
            }
            Err(failure) => {
                assert!(!supported, "{release}: {failure:?}");
                assert_eq!(failure.code, FailureCode::InterruptUnsupported);
            }
        }
        let received = std::fs::read_to_string(&reports).unwrap_or_default();
        let asked: Vec<&str> = received
            .lines()
            .filter(|line| line.contains("decoder.interrupt"))
            .collect();
        assert_eq!(asked.len(), usize::from(supported), "{release}: {received}");
        // The older process never heard the request, so it still decodes the turn.
        let decoded = decoder.output(b"finish\n").await;
        assert!(
            decoded.contains(&Decoded::Status(SessionEvent::TurnFinished)),
            "{release}: {decoded:?}"
        );
        let _ = std::fs::remove_file(&reports);
    }
}

/// The `decoder.open` requests a stand-in collected, in order.
fn decoder_opens(reports: &std::path::Path) -> Vec<Value> {
    std::fs::read_to_string(reports)
        .unwrap_or_default()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|request| request["kind"] == "decoder.open")
        .collect()
}

#[tokio::test]
async fn names_a_session_its_start_launched_before_any_workspace_list() {
    // As after a CLI upgrade: the start runs on a new process that has advertised nothing, and
    // the session's decoder opens at once. Before, it opened unnamed and recorded no usage.
    let reports =
        std::env::temp_dir().join(format!("lervo-start-names-{}.log", std::process::id()));
    let _ = std::fs::remove_file(&reports);
    let core = reporting("current", &reports);
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    core.decoder(&launch).send("hi").await;
    let opens = decoder_opens(&reports);
    assert_eq!(opens.len(), 1, "{opens:?}");
    assert_eq!(opens[0]["sessionId"], launch.session_id.as_str());
    let _ = std::fs::remove_file(&reports);
}

/// A copy of the stand-in that a test may upgrade, and the file its starts are counted in.
fn installed(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
    let directory =
        std::env::temp_dir().join(format!("lervo-core-link-{name}-{}", std::process::id()));
    // An earlier run's process may have had the same ID.
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    let program = directory.join("lervo");
    install_stand_in(&program);
    let starts = directory.join("starts");
    (program, starts)
}

fn following(program: &std::path::Path, starts: &std::path::Path) -> CoreLink {
    CoreLink::new(
        program.display().to_string(),
        vec![
            "current".to_owned(),
            String::new(),
            starts.display().to_string(),
        ],
    )
    .unwrap()
}

/// Installs a new version over `program`, as an upgrade rewrites the file the link points to.
fn upgrade(program: &std::path::Path) {
    let mut text = std::fs::read_to_string(program).unwrap();
    text.push_str("# upgraded\n");
    install(program, &text);
}

fn started(starts: &std::path::Path) -> usize {
    std::fs::read_to_string(starts).map_or(0, |text| text.lines().count())
}

#[tokio::test]
async fn follows_an_upgraded_executable_at_the_next_base_command() {
    let (program, starts) = installed("upgrade");
    let core = following(&program, &starts);
    core.command("workspace.list", none()).await.unwrap();
    core.command("workspace.list", none()).await.unwrap();
    assert_eq!(started(&starts), 1);
    upgrade(&program);
    core.command("workspace.list", none()).await.unwrap();
    assert_eq!(started(&starts), 2);
    // The new process advertised its commands at once, so newer commands still reach it.
    assert!(core.command("provider.list", none()).await.is_ok());
    assert_eq!(started(&starts), 2);
}

/// A traced copy of the stand-in: the link, its program, its starts, and its trace.
fn traced(
    name: &str,
) -> (
    CoreLink,
    std::path::PathBuf,
    std::path::PathBuf,
    std::path::PathBuf,
) {
    traced_as(name, "current")
}

/// A traced copy of the stand-in of `release`.
fn traced_as(
    name: &str,
    release: &str,
) -> (
    CoreLink,
    std::path::PathBuf,
    std::path::PathBuf,
    std::path::PathBuf,
) {
    let (program, starts) = installed(name);
    let trace = program.with_file_name("trace");
    let _ = std::fs::remove_file(&trace);
    let core = CoreLink::new(
        program.display().to_string(),
        vec![
            release.to_owned(),
            String::new(),
            starts.display().to_string(),
            trace.display().to_string(),
        ],
    )
    .unwrap();
    (core, program, starts, trace)
}

/// The trace's lines as `(pid, kind, decoder)`; an exit names no decoder.
fn trace_lines(trace: &std::path::Path) -> Vec<(String, String, String)> {
    std::fs::read_to_string(trace)
        .unwrap_or_default()
        .lines()
        .map(|line| {
            let mut parts = line.split(' ').map(str::to_owned);
            let pid = parts.next().unwrap_or_default();
            let kind = parts.next().unwrap_or_default();
            (pid, kind, parts.next().unwrap_or_default())
        })
        .collect()
}

/// Waits up to five seconds, the bound a swap must meet, until `count` processes have ended, and
/// returns their pids.
async fn exited(trace: &std::path::Path, count: usize) -> Vec<String> {
    let ended = || -> Vec<String> {
        trace_lines(trace)
            .into_iter()
            .filter(|(_, kind, _)| kind == "exit")
            .map(|(pid, _, _)| pid)
            .collect()
    };
    let wait = async {
        while ended().len() < count {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    };
    if tokio::time::timeout(std::time::Duration::from_secs(5), wait)
        .await
        .is_err()
    {
        panic!("{count} processes did not end: {:?}", trace_lines(trace));
    }
    ended()
}

/// Checks that each decoder's requests went where it stood: no process was asked about a
/// decoder it never opened, and none about a decoder that had opened on a newer process since, so
/// a replaced process decoded nothing more of it.
fn assert_requests_followed_opens(trace: &std::path::Path) {
    let lines = trace_lines(trace);
    assert!(
        lines.iter().all(|(_, kind, _)| kind != "not_found"),
        "{lines:?}"
    );
    let mut opened = std::collections::HashMap::new();
    for (pid, kind, decoder) in &lines {
        match kind.as_str() {
            "decoder.open" => {
                opened.insert(decoder.clone(), pid.clone());
            }
            "decoder.send" | "decoder.output" | "decoder.interrupt" | "decoder.answer" => {
                assert_eq!(
                    opened.get(decoder),
                    Some(pid),
                    "{decoder} was asked of a process it left: {lines:?}"
                );
            }
            _ => {}
        }
    }
}

/// The pids of the processes `decoder` opened on, in order.
fn opens_of(trace: &std::path::Path, decoder: &str) -> Vec<String> {
    trace_lines(trace)
        .into_iter()
        .filter(|(_, kind, named)| kind == "decoder.open" && named == decoder)
        .map(|(pid, _, _)| pid)
        .collect()
}

/// The output each process received, as `(pid, Base64 data)`, in order.
fn outputs(starts: &std::path::Path) -> Vec<(String, String)> {
    std::fs::read_to_string(starts.with_extension("outputs"))
        .unwrap_or_default()
        .lines()
        .filter_map(|line| line.split_once(' '))
        .map(|(pid, data)| (pid.to_owned(), data.to_owned()))
        .collect()
}

/// The pid of the process `decoder` first opened on.
fn opened_on(trace: &std::path::Path, decoder: &str) -> String {
    trace_lines(trace)
        .into_iter()
        .find(|(_, kind, named)| kind == "decoder.open" && named == decoder)
        .map(|(pid, _, _)| pid)
        .unwrap()
}

#[tokio::test]
async fn swaps_at_once_and_moves_a_turn_off_the_old_process_at_its_next_line_boundary() {
    // pli_394cf43f: on 2026-12-20 a replaced 0.102.14 process kept every decoder inside a turn,
    // decoded each turn's end, and failed 26 work-record writes, because 0.103.0 had already
    // written records of a schema it cannot read. A replaced process now writes nothing more.
    let (core, program, starts, trace) = traced_as("move", "moving");
    let _ = std::fs::remove_file(starts.with_extension("outputs"));
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut held = core.decoder(&launch);
    held.send("hi").await;
    held.output(b"par").await;
    upgrade(&program);
    assert!(!core.follow_install().await, "the installed CLI started");
    assert_eq!(started(&starts), 2, "a held line does not delay the swap");
    let old = opened_on(&trace, "dec_1");
    // New work reaches the new process while the old one still holds a line.
    let mut fresh = core.decoder(&launch);
    fresh.send("hi").await;
    assert_ne!(old, opened_on(&trace, "dec_2"));
    // Stopping the turn mid-line reaches the process that holds the line.
    held.interrupt().await.unwrap();
    // The line's rest goes to the old process; the turn's end in the same output, to the new one.
    let decoded = held.output(b"tial\nfinish\n").await;
    assert!(
        decoded.contains(&Decoded::Status(SessionEvent::TurnFinished)),
        "{decoded:?}"
    );
    assert!(
        decoded.contains(&Decoded::Reset { lost: false }),
        "the move loses no line: {decoded:?}"
    );
    assert_eq!(
        exited(&trace, 1).await,
        std::slice::from_ref(&old),
        "the old process ended"
    );
    let new = std::fs::read_to_string(&starts)
        .unwrap()
        .lines()
        .nth(1)
        .unwrap()
        .to_owned();
    assert_eq!(opens_of(&trace, "dec_1"), [old.clone(), new.clone()]);
    // The new process heard that the turn runs, so it stops the turn and judges its end.
    assert!(
        trace_lines(&trace).contains(&(new.clone(), "in_turn".to_owned(), "dec_1".to_owned())),
        "{:?}",
        trace_lines(&trace)
    );
    // The old process decoded only the line it held, and never the turn's end.
    let finish = STANDARD.encode(b"finish\n");
    assert_eq!(
        outputs(&starts),
        [
            (old.clone(), STANDARD.encode(b"par")),
            (old, STANDARD.encode(b"tial\n")),
            (new, finish),
        ]
    );
    assert_requests_followed_opens(&trace);
}

#[tokio::test]
async fn moves_a_turn_whose_output_ends_at_a_line_off_a_replaced_process_and_lets_it_end() {
    // The decoder at a line boundary inside a turn holds nothing: the swap lets the old process
    // end at once, and the turn's next output opens on the current one, which stops the turn.
    let (core, program, starts, trace) = traced_as("move-boundary", "moving");
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut running = core.decoder(&launch);
    running.send("hi").await;
    running.output(b"text\n").await;
    let old = opened_on(&trace, "dec_1");
    upgrade(&program);
    assert!(!core.follow_install().await, "the installed CLI started");
    assert_eq!(
        exited(&trace, 1).await,
        std::slice::from_ref(&old),
        "no turn holds it"
    );
    // A stop asked before any more output opens the decoder on the current process.
    let (stop, _) = running.interrupt().await.unwrap();
    assert!(!stop.is_empty(), "the current process stops the turn");
    let new = std::fs::read_to_string(&starts)
        .unwrap()
        .lines()
        .nth(1)
        .unwrap()
        .to_owned();
    assert_eq!(opens_of(&trace, "dec_1"), [old, new.clone()]);
    let interrupts: Vec<_> = trace_lines(&trace)
        .into_iter()
        .filter(|(_, kind, _)| kind == "decoder.interrupt")
        .map(|(pid, _, _)| pid)
        .collect();
    assert_eq!(interrupts, [new]);
    let decoded = running.output(b"finish\n").await;
    assert!(
        decoded.contains(&Decoded::Status(SessionEvent::TurnFinished)),
        "{decoded:?}"
    );
    assert_requests_followed_opens(&trace);
}

/// The processes that were told a session's turn ended, by pid, within `wait`.
async fn told_ended(trace: &std::path::Path, wait: std::time::Duration) -> Vec<(String, String)> {
    let told = || -> Vec<(String, String)> {
        trace_lines(trace)
            .into_iter()
            .filter(|(_, kind, _)| kind == "turns.ended")
            .map(|(pid, _, session)| (pid, session))
            .collect()
    };
    let _ = tokio::time::timeout(wait, async {
        while told().is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await;
    told()
}

/// Waits up to ten seconds for the `count`th process to send its turns.
async fn watching(calls: &mut tokio::sync::mpsc::UnboundedReceiver<CoreCall>, count: usize) {
    let mut seen = 0;
    while seen < count {
        match tokio::time::timeout(std::time::Duration::from_secs(10), calls.recv()).await {
            Ok(Some(CoreCall::Watching)) => seen += 1,
            Ok(Some(_)) => {}
            _ => panic!("only {seen} of {count} processes sent their turns"),
        }
    }
}

#[tokio::test]
async fn tells_the_process_that_replaced_another_of_a_turn_that_ended_on_the_old_one() {
    // pli_18bc49f9: on 2026-12-07 a core swap at 07:59:05 left Noel's turn on the old process. The
    // new one, told by `turns.watch` that the turn ran, held every call for Noel until the
    // session's process ended ten minutes after the turn did.
    let (core, program, starts, trace) = traced_as("turns-ended", "ending");
    let (sender, mut calls) = tokio::sync::mpsc::unbounded_channel();
    let runs = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let running = runs.clone();
    core.report_calls(
        Box::new(move |call| {
            let _ = sender.send(call);
        }),
        Box::new(move || Running {
            turns: if running.load(std::sync::atomic::Ordering::SeqCst) {
                vec![SESSION.to_owned()]
            } else {
                Vec::new()
            },
            ..Running::default()
        }),
    );
    core.command("workspace.list", none()).await.unwrap();
    watching(&mut calls, 1).await;
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut held = core.decoder(&launch);
    // A turn that ends on the process that sends turns tells nobody: that process saw it end.
    held.send("hi").await;
    held.output(b"finish\n").await;
    held.turn_ended();
    assert_eq!(
        told_ended(&trace, std::time::Duration::from_millis(500)).await,
        []
    );
    runs.store(true, std::sync::atomic::Ordering::SeqCst);
    held.send("again").await;
    // A message whose text streams holds the old process, so the turn ends there.
    held.output(b"stream\n").await;
    upgrade(&program);
    assert!(!core.follow_install().await, "the installed CLI started");
    watching(&mut calls, 1).await;
    // The session host counts the turn as ended before it tells the decoder so.
    held.output(b"finish\n").await;
    runs.store(false, std::sync::atomic::Ordering::SeqCst);
    held.turn_ended();
    let told = told_ended(&trace, std::time::Duration::from_secs(5)).await;
    let current = std::fs::read_to_string(&starts)
        .unwrap()
        .lines()
        .nth(1)
        .unwrap()
        .to_owned();
    assert_eq!(told, [(current, SESSION.to_owned())]);
    assert_ne!(opened_on(&trace, "dec_1"), told[0].0, "not the old process");
    // Once is enough: a second word of the same end tells nothing more.
    held.turn_ended();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(told_ended(&trace, std::time::Duration::ZERO).await.len(), 1);
}

/// The processes that were told another process is asked for the turns, by pid, within `wait`.
async fn told_unwatched(trace: &std::path::Path, wait: std::time::Duration) -> Vec<String> {
    let told = || -> Vec<String> {
        trace_lines(trace)
            .into_iter()
            .filter(|(_, kind, _)| kind == "turns.unwatch")
            .map(|(pid, _, _)| pid)
            .collect()
    };
    let _ = tokio::time::timeout(wait, async {
        while told().is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await;
    told()
}

#[tokio::test]
async fn tells_the_process_it_replaced_that_its_turns_are_no_longer_heard() {
    // pli_3c8d04bb: on 2026-12-18 between 13:57Z and 14:19Z two replaced processes kept looking
    // at the records and logged 30 work_call_given lines for calls the session host dropped, since
    // it hears turns only from the process it asked last.
    let (core, program, starts, trace) = traced_as("turns-unwatch", "draining");
    let (sender, mut calls) = tokio::sync::mpsc::unbounded_channel();
    core.report_calls(
        Box::new(move |call| {
            let _ = sender.send(call);
        }),
        Box::new(Running::default),
    );
    core.command("workspace.list", none()).await.unwrap();
    watching(&mut calls, 1).await;
    // The first process asked is told nothing: no other was asked before it.
    assert_eq!(
        told_unwatched(&trace, std::time::Duration::from_millis(300)).await,
        Vec::<String>::new()
    );
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    // A turn inside a streaming message keeps the old process running after the swap.
    let mut held = core.decoder(&launch);
    held.send("hi").await;
    held.output(b"stream\n").await;
    upgrade(&program);
    assert!(!core.follow_install().await, "the installed CLI started");
    watching(&mut calls, 1).await;
    let told = told_unwatched(&trace, std::time::Duration::from_secs(5)).await;
    let first = std::fs::read_to_string(&starts)
        .unwrap()
        .lines()
        .next()
        .unwrap()
        .to_owned();
    assert_eq!(told, [first], "only the process asked before");
    assert_eq!(opened_on(&trace, "dec_1"), told[0]);
    held.output(b"finish\n").await;
    held.turn_ended();
}

#[tokio::test]
async fn lets_the_old_process_end_while_an_idle_session_leaves_half_a_line() {
    // pli_dba1a245: on 2026-12-04 a resident process ran v0.84.0 for eight hours after v0.85.0 was
    // installed. Idle agents' terminals end their output at the prompt, without a newline, so each
    // decoder held the old process for a line that never finished, and its sessions never moved.
    let (core, program, _starts, trace) = traced("idle-prompt");
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut idle = core.decoder(&launch);
    idle.send("hi").await;
    idle.output(b"finish\n").await;
    idle.output(b"> ").await;
    upgrade(&program);
    assert!(!core.follow_install().await, "the installed CLI started");
    // The old process ends although the idle session writes nothing more.
    let ended = exited(&trace, 1).await;
    assert_eq!(ended, [opened_on(&trace, "dec_1")]);
    // Its next output opens on the current process and says the half line was lost.
    let decoded = idle.output(b"ok\n").await;
    assert!(
        decoded.contains(&Decoded::Reset { lost: true }),
        "{decoded:?}"
    );
    let opens = trace_lines(&trace)
        .into_iter()
        .filter(|(_, kind, decoder)| kind == "decoder.open" && decoder == "dec_1")
        .count();
    assert_eq!(opens, 2);
}

#[tokio::test]
async fn completes_each_swap_while_turns_overlap_without_pause() {
    // On 2026-11-30 a resident process ran v0.72.0 for hours after v0.74.0 was installed: it was
    // replaced only when no turn held it, and a working team always had one running.
    const UPGRADES: usize = 4;
    let (core, program, starts, trace) = traced("overlap");
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut running = core.decoder(&launch);
    let mut next = core.decoder(&launch);
    running.send("hi").await;
    for upgrades in 1..=UPGRADES {
        upgrade(&program);
        assert!(!core.follow_install().await);
        assert_eq!(started(&starts), upgrades + 1, "no swap waits for a pause");
        // The next turn starts on the new process before the running one finishes, so a turn
        // always runs.
        next.send("hi").await;
        running.output(b"finish\n").await;
        exited(&trace, upgrades).await;
        std::mem::swap(&mut running, &mut next);
    }
    running.output(b"finish\n").await;
    assert_requests_followed_opens(&trace);
}

#[tokio::test]
async fn keeps_a_turn_that_opens_while_a_swap_happens_on_its_process() {
    // Orin's review of #773: a decoder between turns asked its process to start one, a swap made
    // another process current meanwhile, and the old one ended before the answer's turn held it.
    let (core, program, starts, trace) = traced("swap-mid-request");
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut decoder = core.decoder(&launch);
    decoder.send("hi").await;
    decoder.output(b"finish\n").await;
    let swap = while_slow_waits(&starts, async {
        upgrade(&program);
        assert!(!core.follow_install().await, "the installed CLI started");
    });
    let ((_, decoded), ()) = tokio::join!(decoder.send("slow"), swap);
    assert!(
        decoded
            .iter()
            .any(|event| matches!(event, Decoded::Status(SessionEvent::TurnStarted))),
        "{decoded:?}"
    );
    decoder.output(b"tail\n").await;
    decoder.output(b"finish\n").await;
    exited(&trace, 1).await;
    assert_requests_followed_opens(&trace);
}

#[tokio::test]
async fn keeps_the_old_process_when_the_new_executable_exits_at_once() {
    // A check during `npm install -g` may find an executable that starts but cannot serve.
    let (program, starts) = installed("unfinished");
    let core = following(&program, &starts);
    core.command("workspace.list", none()).await.unwrap();
    let complete = std::fs::read_to_string(&program).unwrap();
    install(&program, "#!/bin/sh\nexit 1\n");
    assert!(
        core.follow_install().await,
        "the outdated process still takes new work"
    );
    assert!(core.command("provider.list", none()).await.is_ok());
    assert_eq!(started(&starts), 1, "the outdated process kept serving");
    install(&program, &format!("{complete}# upgraded\n"));
    assert!(
        !core.follow_install().await,
        "a later check starts the installed one"
    );
    assert_eq!(started(&starts), 2);
}

#[tokio::test]
async fn keeps_the_old_process_when_the_new_executable_cannot_start() {
    use std::os::unix::fs::PermissionsExt;
    let (program, starts) = installed("broken");
    let core = following(&program, &starts);
    core.command("workspace.list", none()).await.unwrap();
    upgrade(&program);
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(core.command("workspace.list", none()).await.is_ok());
    assert_eq!(started(&starts), 1);
    assert!(
        core.follow_install().await,
        "the outdated process still takes new work"
    );
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(
        !core.follow_install().await,
        "a later check starts the installed one"
    );
    assert_eq!(started(&starts), 2);
}

/// Stages beside `program` a new version that starts and answers nothing until `gate` exists, as
/// an executable that hangs in an unfinished install does; from then on it serves as the stand-in
/// does. Renaming the staged file over `program` installs it and leaves the running process its
/// own script.
fn silent(program: &std::path::Path, gate: &std::path::Path) -> std::path::PathBuf {
    let _ = std::fs::remove_file(gate);
    let script = format!(
        "#!/bin/sh\n[ -n \"$3\" ] && printf 'started\\n' >> \"$3\"\n\
         while [ ! -e '{}' ]; do sleep 0.05; done\n\
         exec '{}/tests/fake-resident.sh' \"$1\" \"$2\" '' \"$4\"\n",
        gate.display(),
        env!("CARGO_MANIFEST_DIR"),
    );
    let staged = program.with_file_name("lervo.next");
    install(&staged, &script);
    staged
}

/// How long a request may take to be answered by a process that already runs.
const PROMPT: std::time::Duration = std::time::Duration::from_secs(5);

/// Starts the check that follows the installed executable and waits until its new process runs,
/// so the check holds the swap from here on.
async fn checking(core: &CoreLink, starts: &std::path::Path) -> tokio::task::JoinHandle<bool> {
    let begun = started(starts);
    let check = tokio::spawn({
        let core = core.clone();
        async move { core.follow_install().await }
    });
    let wait = async {
        while started(starts) == begun {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    };
    if tokio::time::timeout(PROMPT, wait).await.is_err() {
        panic!("the check started no process");
    }
    check
}

#[tokio::test]
async fn answers_a_base_command_from_the_old_process_while_a_new_one_never_answers() {
    // Issue #780: an installed executable that started and never answered held the check's swap
    // for the whole command deadline. Each base command waited behind it and then for a swap of
    // its own, so the interface's workspace list stalled for minutes.
    let (program, starts) = installed("silent");
    let next = silent(&program, &program.with_file_name("gate"));
    let core = following(&program, &starts);
    core.command("workspace.list", none()).await.unwrap();
    std::fs::rename(&next, &program).unwrap();
    let check = checking(&core, &starts).await;
    let commands = async {
        core.command("workspace.list", none()).await.unwrap();
        core.command("workspace.start", arguments("go"))
            .await
            .unwrap();
        // A command only the advertising process knows still finds that process current.
        core.command("provider.list", none()).await.unwrap();
    };
    if tokio::time::timeout(PROMPT, commands).await.is_err() {
        panic!("a base command waited for the new process");
    }
    assert_eq!(started(&starts), 2, "no command started another process");
    assert!(!check.is_finished(), "only the check waits for the new one");
    check.abort();
}

#[tokio::test]
async fn answers_the_base_command_that_starts_a_swap_before_a_new_process_that_never_answers() {
    // Issue #794: a base command that found no swap in progress started one itself and waited for
    // the new process up to the whole command deadline, so the interface's list stalled for two
    // minutes. It now waits a short bound, and the swap goes on by itself.
    let (program, starts) = installed("starting");
    let gate = program.with_file_name("gate");
    let next = silent(&program, &gate);
    let core = following(&program, &starts);
    core.command("workspace.list", none()).await.unwrap();
    std::fs::rename(&next, &program).unwrap();
    let list = core.command("workspace.list", none());
    if tokio::time::timeout(PROMPT, list).await.is_err() {
        panic!("the base command that started the swap waited for the new process");
    }
    assert_eq!(started(&starts), 2, "the command started the new process");
    // The swap goes on: once the new process answers, it becomes current without a second start.
    std::fs::write(&gate, "").unwrap();
    let swapped = async {
        while core.follow_install().await {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    };
    if tokio::time::timeout(PROMPT, swapped).await.is_err() {
        panic!("the swap did not go on");
    }
    core.command("workspace.list", none()).await.unwrap();
    assert_eq!(started(&starts), 2, "the swap in progress was the only one");
}

#[tokio::test]
async fn starts_one_new_process_when_base_commands_arrive_during_a_swap() {
    let (core, program, starts, trace) = traced("single-flight");
    let gate = program.with_file_name("gate");
    let next = silent(&program, &gate);
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut before = core.decoder(&launch);
    before.send("hi").await;
    before.output(b"finish\n").await;
    std::fs::rename(&next, &program).unwrap();
    let check = checking(&core, &starts).await;
    let list = || core.command("workspace.list", none());
    let lists = async { tokio::join!(list(), list(), list(), list()) };
    let Ok(answers) = tokio::time::timeout(PROMPT, lists).await else {
        panic!("a base command waited for the new process");
    };
    assert!(answers.0.is_ok() && answers.1.is_ok() && answers.2.is_ok() && answers.3.is_ok());
    assert_eq!(started(&starts), 2, "the swap in progress is the only one");
    std::fs::write(&gate, "").unwrap();
    assert!(!check.await.unwrap(), "the new process answered");
    // The swap the check held completed: the old process ended and new work is on the new one.
    assert_eq!(exited(&trace, 1).await, [opened_on(&trace, "dec_1")]);
    let mut after = core.decoder(&launch);
    after.send("hi").await;
    assert_ne!(opened_on(&trace, "dec_1"), opened_on(&trace, "dec_2"));
    list().await.unwrap();
    assert!(!core.follow_install().await);
    assert_eq!(started(&starts), 2);
}

#[tokio::test]
async fn follows_once_when_base_commands_race_after_an_upgrade() {
    let (program, starts) = installed("race");
    let core = following(&program, &starts);
    core.command("workspace.list", none()).await.unwrap();
    upgrade(&program);
    let list = || core.command("workspace.list", none());
    let answers = tokio::join!(list(), list(), list(), list());
    assert!(answers.0.is_ok() && answers.1.is_ok() && answers.2.is_ok() && answers.3.is_ok());
    assert_eq!(started(&starts), 2, "one command followed the upgrade");
    // The new process is current and advertised its commands, so nothing follows again.
    assert!(core.command("provider.list", none()).await.is_ok());
    assert!(!core.follow_install().await);
    assert_eq!(started(&starts), 2);
}

#[tokio::test]
async fn keeps_a_decoders_process_when_a_base_command_answers_during_the_swap() {
    // The base command that answers from the old process settles while the swap completes. A
    // decoder's request in flight on that process must still find it afterwards (#773).
    let (core, program, starts, trace) = traced("swap-pinned");
    let gate = program.with_file_name("gate");
    let next = silent(&program, &gate);
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut decoder = core.decoder(&launch);
    decoder.send("hi").await;
    decoder.output(b"finish\n").await;
    std::fs::rename(&next, &program).unwrap();
    let check = checking(&core, &starts).await;
    let swap = while_slow_waits(&starts, async {
        std::fs::write(&gate, "").unwrap();
        assert!(!check.await.unwrap(), "the new process answered");
    });
    let list = core.command("workspace.list", none());
    let ((_, decoded), listed, ()) = tokio::join!(decoder.send("slow"), list, swap);
    assert!(listed.is_ok());
    assert!(
        decoded
            .iter()
            .any(|event| matches!(event, Decoded::Status(SessionEvent::TurnStarted))),
        "{decoded:?}"
    );
    assert_eq!(started(&starts), 2);
    decoder.output(b"tail\n").await;
    decoder.output(b"finish\n").await;
    assert_eq!(exited(&trace, 1).await, [opened_on(&trace, "dec_1")]);
    assert_requests_followed_opens(&trace);
}

/// The requests of `kind` a stand-in collected, in order.
fn collected(reports: &std::path::Path, kind: &str) -> Vec<Value> {
    std::fs::read_to_string(reports)
        .unwrap_or_default()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|request| request["kind"] == kind)
        .collect()
}

#[tokio::test]
async fn names_the_running_sessions_on_a_join_only_to_a_process_that_advertised_it() {
    for (release, named) in [("joins", false), ("running", true)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-room-running-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        // No workspace list comes first: the link asks the process what it advertises before it
        // builds the request, so the first join after a restart names the sessions too.
        let core = reporting(release, &reports);
        let Value::Object(joining) = json!({
            "workspaceId": "wsp_1",
            "agentId": "agt_arin",
            "runningSessionIds": ["ses_working"],
        }) else {
            unreachable!()
        };
        let joined = core.command("room.join", joining).await.unwrap();
        assert_eq!(joined.result.get("agentId"), Some(&json!("agt_arin")));
        let requests = collected(&reports, "core.command");
        assert_eq!(requests.len(), 1, "{release}");
        let arguments = &requests[0]["arguments"];
        assert_eq!(arguments["agentId"], "agt_arin", "{release}");
        let expected = if named {
            json!(["ses_working"])
        } else {
            Value::Null
        };
        assert_eq!(arguments["runningSessionIds"], expected, "{release}");
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn routes_mentions_only_through_a_process_that_advertised_deliveries() {
    for (release, routed) in [("rooms", true), ("current", false)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-decoder-deliveries-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        core.command("workspace.list", none()).await.unwrap();
        let launch = core
            .command("workspace.start", arguments("go"))
            .await
            .unwrap()
            .launch
            .unwrap();
        let mut decoder = core.decoder(&launch);
        let (input, _) = encoded(
            decoder
                .send_delivery("[Lervo room] From Ciel (Developer):\nhi", "dlv_1")
                .await,
        );
        assert!(!input.is_empty(), "{release}: the decoder did not open");
        let opened = collected(&reports, "decoder.open");
        assert_eq!(
            opened[0].get("deliveries").is_some(),
            routed,
            "{release}: {opened:?}"
        );
        let sent = collected(&reports, "decoder.send");
        assert_eq!(
            sent[0].get("deliveryId").is_some(),
            routed,
            "{release}: {sent:?}"
        );
        let decoded = decoder.output(b"mention\n").await;
        let delivered: Vec<_> = decoded
            .iter()
            .filter_map(|event| match event {
                Decoded::Delivery(delivery) => Some(delivery),
                _ => None,
            })
            .collect();
        if routed {
            assert_eq!(delivered.len(), 1, "{decoded:?}");
            assert_eq!(delivered[0].agent_id, "agt_arin");
            assert_eq!(delivered[0].session_id, None);
            assert!(delivered[0].text.starts_with("[Lervo room] From Elio"));
        }
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn opens_a_decoder_routed_again_on_the_process_that_replaced_a_crashed_one() {
    // On 2026-11-29 the resident process ended repeatedly. Each decoder then opened again on the
    // new process unrouted, because the advertisement it went by named the ended process, and
    // the mentions delivered to it showed as the owner's messages.
    let reports =
        std::env::temp_dir().join(format!("lervo-reopen-routed-{}.log", std::process::id()));
    let _ = std::fs::remove_file(&reports);
    let core = reporting("rooms", &reports);
    core.command("workspace.list", none()).await.unwrap();
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    let crashed = core
        .command("workspace.start", arguments("crash"))
        .await
        .unwrap_err();
    assert_eq!(crashed.code, FailureCode::ApplicationUnavailable);
    let mut decoder = core.decoder(&launch);
    let (input, _) = encoded(
        decoder
            .send_delivery("[Lervo room] From Ciel (Developer):\nhi", "dlv_1")
            .await,
    );
    assert!(!input.is_empty(), "the decoder did not open");
    let opened = collected(&reports, "decoder.open");
    assert_eq!(opened.len(), 1, "{opened:?}");
    assert_eq!(opened[0]["sessionId"], launch.session_id.as_str());
    assert_eq!(opened[0]["deliveries"], true);
    let sent = collected(&reports, "decoder.send");
    assert_eq!(sent[0]["deliveryId"], "dlv_1");
    let _ = std::fs::remove_file(&reports);
}

#[tokio::test]
async fn asks_for_questions_and_answers_them_only_through_a_process_that_advertised_it() {
    for (release, supported) in [("questions", true), ("current", false)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-decoder-questions-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        core.command("workspace.list", none()).await.unwrap();
        let launch = core
            .command("workspace.start", arguments("go"))
            .await
            .unwrap()
            .launch
            .unwrap();
        let mut decoder = core.decoder(&launch);
        let (input, _) = decoder.send("hi").await;
        assert_eq!(input, b"hi\n");
        let answers =
            std::collections::BTreeMap::from([("Which color?".to_owned(), "Blue".to_owned())]);
        if !supported {
            let refused = decoder
                .answer("req_1", &answers, "msg_0123456789abcdef01234567")
                .await
                .unwrap_err();
            assert_eq!(refused.code, FailureCode::QuestionNotOpen);
            assert!(decoder.take_replies().is_empty());
            continue;
        }
        let started = std::fs::read_to_string(&reports).unwrap();
        assert!(started.contains(r#""questions":true"#), "{started}");
        let decoded = decoder.output(b"ask\n").await;
        let Some(Decoded::Conversation(Input::Item {
            content: Content::Question { text, choices },
            ..
        })) = decoded.first()
        else {
            panic!("{decoded:?}");
        };
        assert_eq!(text, "Which color?");
        assert!(
            choices
                .as_deref()
                .is_some_and(|json| json.contains("req_1"))
        );
        assert!(decoded.contains(&Decoded::Status(SessionEvent::QuestionAsked)));
        assert_eq!(decoder.take_replies(), b"allow\n");
        assert!(decoder.take_replies().is_empty());
        let (bytes, shown) = decoder
            .answer("req_1", &answers, "msg_0123456789abcdef01234567")
            .await
            .unwrap();
        assert_eq!(bytes, b"Blue\n");
        // The owner's words, and the turn that goes on.
        assert_eq!(shown.len(), 2);
        let _ = std::fs::remove_file(&reports);
    }
}

/// The list changes `core` reports from now on.
fn changes(core: &CoreLink) -> tokio::sync::mpsc::UnboundedReceiver<ListChange> {
    let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
    core.report_changes(Box::new(move |change| {
        let _ = sender.send(change);
    }));
    receiver
}

/// How often the stand-in was asked to watch, by the lines it collected.
fn watch_asks(reports: &std::path::Path) -> usize {
    std::fs::read_to_string(reports)
        .unwrap_or_default()
        .lines()
        .filter(|line| line.contains("changes.watch"))
        .count()
}

#[tokio::test]
async fn asks_a_core_that_advertises_it_to_watch_once_and_passes_its_changes_on() {
    let reports = std::env::temp_dir().join(format!("lervo-watch-asks-{}.log", std::process::id()));
    let _ = std::fs::remove_file(&reports);
    let core = reporting("watching", &reports);
    let mut seen = changes(&core);
    core.command("workspace.list", none()).await.unwrap();

    // Once the watch runs, every list reloads, since a change before it went unseen; the
    // core's own report arrives beside them, in either order.
    let mut first = Vec::new();
    for _ in 0..3 {
        let change = tokio::time::timeout(std::time::Duration::from_secs(10), seen.recv());
        first.push(change.await.unwrap().unwrap());
    }
    assert!(first.contains(&ListChange::Workspaces));
    assert!(first.contains(&ListChange::Agents(None)));
    assert!(first.contains(&ListChange::Agents(Some("prj_1".to_owned()))));

    // The interface's next lists ask nothing more of the same process.
    core.command("workspace.list", none()).await.unwrap();
    core.command("workspace.list", none()).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(watch_asks(&reports), 1);
    assert!(seen.try_recv().is_err(), "nothing changed since");
    let _ = std::fs::remove_file(&reports);
}

#[tokio::test]
async fn asks_no_core_to_watch_that_did_not_advertise_it_or_when_nothing_listens() {
    for (release, listens) in [("current", true), ("older", true), ("watching", false)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-watch-none-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        let mut seen = listens.then(|| changes(&core));
        core.command("workspace.list", none()).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert_eq!(watch_asks(&reports), 0, "{release}");
        if let Some(seen) = &mut seen {
            assert!(seen.try_recv().is_err(), "{release}");
        }
        // The link still answers: an unasked process never saw a request it cannot validate.
        core.command("workspace.list", none()).await.unwrap();
        let _ = std::fs::remove_file(&reports);
    }
}

#[tokio::test]
async fn asks_again_at_the_next_list_after_a_core_refused_to_watch() {
    let reports =
        std::env::temp_dir().join(format!("lervo-watch-refused-{}.log", std::process::id()));
    let _ = std::fs::remove_file(&reports);
    let core = reporting("unwatching", &reports);
    let mut seen = changes(&core);
    for asked in 1..=2 {
        core.command("workspace.list", none()).await.unwrap();
        for _ in 0..100 {
            if watch_asks(&reports) == asked {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert_eq!(watch_asks(&reports), asked);
        // The refusal must be recorded before the next list, or that list would not ask.
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert!(
        seen.try_recv().is_err(),
        "a watch that never ran reloads nothing"
    );
    let _ = std::fs::remove_file(&reports);
}

#[tokio::test]
async fn asks_an_unreachable_core_again_and_reports_every_list_once_it_answers() {
    // On 2026-11-30 the first list after a session host restart failed while the resident
    // process was starting, and nothing asked again.
    for release in ["fragile", "brittle"] {
        let directory = std::env::temp_dir().join(format!(
            "lervo-core-link-revive-{release}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).unwrap();
        let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
        let arguments = [release, "reports", "starts"]
            .map(|name| match name {
                "reports" | "starts" => directory.join(name).display().to_string(),
                release => release.to_owned(),
            })
            .to_vec();
        let core = CoreLink::new(path, arguments).unwrap();
        let mut seen = changes(&core);

        let failure = core.command("workspace.list", none()).await.unwrap_err();
        assert_eq!(
            failure.code,
            FailureCode::ApplicationUnavailable,
            "{release}"
        );
        assert!(seen.try_recv().is_err(), "{release}: nothing answered yet");

        // The session host asks again by itself; the interface is told when the core answers.
        // A watching core's own report of one project may arrive between the two.
        let mut told = Vec::new();
        while !(told.contains(&ListChange::Workspaces) && told.contains(&ListChange::Agents(None)))
        {
            let change = tokio::time::timeout(std::time::Duration::from_secs(10), seen.recv());
            told.push(change.await.expect(release).unwrap());
        }
        core.command("workspace.list", none()).await.unwrap();
        let starts = std::fs::read_to_string(directory.join("starts")).unwrap();
        assert_eq!(
            starts.lines().count(),
            2,
            "{release}: one start failed, one answers"
        );
        let _ = std::fs::remove_dir_all(&directory);
    }
}

#[tokio::test]
async fn asks_for_the_background_work_and_the_activity_only_of_a_process_that_advertised_them() {
    let counts = BackgroundCounts {
        command: 2,
        subagent: 1,
        monitor: 0,
        other: 0,
    };
    for (release, asks) in [("signals", true), ("current", false)] {
        let reports = std::env::temp_dir().join(format!(
            "lervo-decoder-signals-{release}-{}.log",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&reports);
        let core = reporting(release, &reports);
        core.command("workspace.list", none()).await.unwrap();
        let launch = core
            .command("workspace.start", arguments("go"))
            .await
            .unwrap()
            .launch
            .unwrap();
        let mut decoder = core.decoder(&launch);
        decoder.send("hi").await;
        let opened = collected(&reports, "decoder.open");
        let expected = if asks { json!(true) } else { Value::Null };
        assert_eq!(opened[0]["background"], expected, "{release}");
        assert_eq!(opened[0]["activity"], expected, "{release}");

        if asks {
            // Apart from the events, so the turn's state stays as its status events left it.
            let decoded = decoder.output(b"work\n").await;
            assert_eq!(
                decoded,
                [
                    Decoded::Background(vec![BackgroundTask {
                        id: "b1".to_owned(),
                        kind: BackgroundKind::Command,
                        description: "pnpm test --watch".to_owned(),
                        started_at_ms: 7,
                    }]),
                    Decoded::Activity(TurnActivity::Retrying {
                        attempt: 4,
                        max_attempts: Some(10),
                        delay_ms: Some(30_000),
                    }),
                ]
            );
        }

        core.session_exited(&launch.session_id, Some(0), None, Some(counts))
            .await;
        let exits = collected(&reports, "session.exited");
        let expected = if asks {
            json!({"command": 2, "subagent": 1, "monitor": 0, "other": 0})
        } else {
            Value::Null
        };
        assert_eq!(exits[0]["backgroundTasks"], expected, "{release}");
        let _ = std::fs::remove_file(&reports);
    }
}

/// A notice's sentence travels as a parameter, which every session host carries. A property beside
/// the parameters would fail the whole response, and its notice would be lost.
#[tokio::test]
async fn carries_a_notice_sentence_as_a_parameter() {
    let core = core("fake-resident.sh");
    let launch = core
        .command("workspace.start", arguments("go"))
        .await
        .unwrap()
        .launch
        .unwrap();
    let mut decoder = core.decoder(&launch);
    let notice = |decoded: &[Decoded]| match decoded {
        [
            Decoded::Conversation(Input::Item {
                content: Content::LervoNotice { code, parameters },
                ..
            }),
            ..,
        ] => (code.clone(), parameters.get("sentence").cloned()),
        other => panic!("{other:?}"),
    };
    assert_eq!(
        notice(&decoder.output(b"sentence\n").await),
        (
            "room_from_a_newer_core".to_owned(),
            Some(NoticeValue::Text("3 messages wait for Sena.".to_owned()))
        )
    );
    let lost = decoder.output(b"beside\n").await;
    assert_eq!(notice(&lost), ("core_link_unavailable".to_owned(), None));
    assert!(lost.contains(&Decoded::Reset { lost: true }), "{lost:?}");
}
