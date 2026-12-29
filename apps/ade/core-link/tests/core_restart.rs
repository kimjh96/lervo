//! Stream decoders and commands across a resident process that ends and starts again, against
//! the stand-in resident process (ADE core link, "Failure meaning").
//!
//! On 2026-11-30 teammates' answers to mentions were lost while the resident process restarted.
//! A decoder that opens unnamed or unrouted routes nothing: its finished turns deliver no mention
//! and no answer, and a turn delivered to it shows as the owner's message.
//!
//! These tests show what the session host asks of a resident process. The stand-in routes a
//! decoder as soon as a `decoder.open` says `deliveries: true`. The real core routes it only once
//! it has loaded the decoder's conversation, after it answered the open, so a delivery asserted
//! here in the request right after an open is one the real core may not produce yet.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use std::time::Duration;

use lervo_core_link::{CoreLink, LinkDecoder};
use lervo_session_core::ports::{
    ConversationMode, Core, CoreReport, Decoded, DeliveredTurn, FailureCode, Launch, StreamDecoder,
};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};
use serde_json::{Map, Value, json};

const SESSION: &str = "0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c";
const DELIVERED: &str = "[Lervo room] From Ciel (Developer):\nhi";

/// A stand-in resident process of one release, the requests it collects, and its starts.
struct Resident {
    core: CoreLink,
    requests: PathBuf,
    starts: PathBuf,
    lists: PathBuf,
    /// What the link reported for the diagnostics log.
    reports: Arc<Mutex<Vec<CoreReport>>>,
}

impl Resident {
    fn new(name: &str, release: &str) -> Self {
        let directory =
            std::env::temp_dir().join(format!("lervo-core-restart-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).unwrap();
        let requests = directory.join("requests");
        let starts = directory.join("starts");
        let lists = directory.join("lists");
        let core = CoreLink::new(
            format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR")),
            vec![
                release.to_owned(),
                requests.display().to_string(),
                starts.display().to_string(),
                String::new(),
                lists.display().to_string(),
            ],
        )
        .unwrap();
        let reports = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&reports);
        core.report_to(Arc::new(move |report| kept.lock().unwrap().push(report)));
        Self {
            core,
            requests,
            starts,
            lists,
            reports,
        }
    }

    /// The requests of `kind` the stand-in collected, in order.
    fn collected(&self, kind: &str) -> Vec<Value> {
        std::fs::read_to_string(&self.requests)
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter(|request| request["kind"] == kind)
            .collect()
    }

    fn started(&self) -> usize {
        lines(&self.starts)
    }

    /// How many times the stand-in was asked for its workspace list.
    fn listed(&self) -> usize {
        lines(&self.lists)
    }

    /// What the link reported about decoders. A process's end is reported on its own time.
    fn reported(&self) -> Vec<CoreReport> {
        let reports = self.reports.lock().unwrap();
        reports
            .iter()
            .filter(|report| !matches!(report, CoreReport::CoreExited { .. }))
            .cloned()
            .collect()
    }

    /// A decoder for the session, as the session host makes one for a session it starts.
    fn decoder(&self) -> LinkDecoder {
        self.core.decoder(&Launch {
            session_id: SESSION.to_owned(),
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
        })
    }

    /// Ends the running resident process, as a crash does.
    async fn crash(&self) {
        let Value::Object(arguments) = json!({"instruction": "crash", "repository": "prj_1"})
        else {
            unreachable!()
        };
        let crashed = self
            .core
            .command("workspace.start", arguments)
            .await
            .unwrap_err();
        assert_eq!(crashed.code, FailureCode::ApplicationUnavailable);
    }

    async fn list(&self) {
        self.core
            .command("workspace.list", Map::new())
            .await
            .unwrap();
    }
}

fn lines(file: &Path) -> usize {
    std::fs::read_to_string(file).map_or(0, |text| text.lines().count())
}

fn deliveries(decoded: &[Decoded]) -> usize {
    decoded
        .iter()
        .filter(|event| matches!(event, Decoded::Delivery(_)))
        .count()
}

/// Whether the first thing shown is a sender's message, as a routed delivered turn shows, rather
/// than the owner's.
fn shows_its_sender(shown: &[Decoded]) -> bool {
    match shown.first() {
        Some(Decoded::Conversation(Input::Item { content, .. })) => {
            assert!(matches!(
                content,
                Content::PeerMessage { .. } | Content::UserMessage { .. }
            ));
            matches!(content, Content::PeerMessage { .. })
        }
        other => panic!("{other:?}"),
    }
}

fn assert_named_and_routed(opened: &Value) {
    assert_eq!(opened["sessionId"], SESSION, "{opened}");
    assert_eq!(opened["deliveries"], true, "{opened}");
}

/// The bytes and what to show of a delivered turn the core answered for.
fn encoded(turn: DeliveredTurn) -> (Vec<u8>, Vec<Decoded>) {
    match turn {
        DeliveredTurn::Encoded(bytes, shown) => (bytes, shown),
        other => panic!("expected an encoded turn, got {other:?}"),
    }
}

#[tokio::test]
async fn opens_a_decoder_named_and_routed_on_a_process_that_advertised_nothing_yet() {
    // As after a session host restart: a mention resumes a session before the interface asked
    // for any workspace list. Before, the decoder opened unnamed and unrouted, and the delivered
    // turn showed as the owner's message.
    let resident = Resident::new("first", "rooms");
    let mut decoder = resident.decoder();
    let (input, shown) = encoded(decoder.send_delivery(DELIVERED, "dlv_1").await);
    assert!(!input.is_empty(), "the decoder did not open");
    let opened = resident.collected("decoder.open");
    assert_eq!(opened.len(), 1, "{opened:?}");
    assert_named_and_routed(&opened[0]);
    assert_eq!(resident.collected("decoder.send")[0]["deliveryId"], "dlv_1");
    assert!(shows_its_sender(&shown), "{shown:?}");
    assert_eq!(deliveries(&decoder.output(b"mention\n").await), 1);
    assert_eq!(resident.reported(), []);
}

#[tokio::test]
async fn opens_a_decoder_named_and_routed_after_a_process_that_advertised_nothing_died() {
    // The process ends before anything asked it for a workspace list, and the next output starts
    // a new one. Before, no process had advertised, so nothing asked the new one either.
    let resident = Resident::new("unlisted", "rooms");
    resident.crash().await;
    assert_eq!(resident.started(), 1);
    let mut decoder = resident.decoder();
    let decoded = decoder.output(b"mention\n").await;
    assert_eq!(resident.started(), 2);
    assert_eq!(deliveries(&decoded), 1, "{decoded:?}");
    let opened = resident.collected("decoder.open");
    assert_eq!(opened.len(), 1, "{opened:?}");
    assert_named_and_routed(&opened[0]);
    assert_eq!(resident.reported(), []);
}

#[tokio::test]
async fn keeps_a_turn_routed_when_its_process_dies_in_the_middle_of_it() {
    let resident = Resident::new("mid-turn", "rooms");
    resident.list().await;
    let mut decoder = resident.decoder();
    let (_, shown) = encoded(decoder.send_delivery(DELIVERED, "dlv_1").await);
    assert!(shows_its_sender(&shown), "{shown:?}");
    resident.crash().await;
    // The turn's next output starts a new process, and the decoder opens on it named and routed,
    // so the answer the turn ends with reaches the conversation's agents.
    let decoded = decoder.output(b"mention\n").await;
    assert_eq!(resident.started(), 2);
    assert!(decoded.contains(&Decoded::Status(SessionEvent::TurnFinished)));
    assert_eq!(deliveries(&decoded), 1, "{decoded:?}");
    let opened = resident.collected("decoder.open");
    assert_eq!(opened.len(), 2, "{opened:?}");
    assert_named_and_routed(&opened[0]);
    assert_named_and_routed(&opened[1]);
    // The move inside the turn is reported: this process did not say it can hear the turn run.
    assert_eq!(
        resident.reported(),
        [CoreReport::DecoderMoved {
            session_id: SESSION.to_owned(),
            from: 1,
            to: 2,
            carried: false,
        }]
    );
}

#[tokio::test]
async fn sends_a_newer_command_to_the_process_that_replaced_a_crashed_one() {
    // Before, a command outside the base three failed with `command_unsupported` after a restart
    // until the interface's next workspace list, as `room.join` did for a mention. The session
    // host refused it for one of two reasons, and the diagnostics log of 2026-11-30 holds such a
    // refusal within 10 ms of a resumed session at 02:43:48Z and at 02:58:20Z, from a core that
    // names every command the app sends.
    for (name, listed) in [("replaced", true), ("forgotten", false)] {
        let resident = Resident::new(&format!("command-{name}"), "rooms");
        if listed {
            // The ended process advertised the command, so the request was pinned to its
            // generation and failed as replaced.
            resident.list().await;
        }
        // Otherwise no process ever advertised: the first one ended before any list.
        resident.crash().await;
        let providers = resident
            .core
            .command("provider.list", Map::new())
            .await
            .unwrap();
        assert_eq!(
            providers.result.get("defaultProvider"),
            Some(&json!("claude")),
            "{name}"
        );
        assert_eq!(resident.started(), 2, "{name}");
    }
}

#[tokio::test]
async fn refuses_a_newer_command_the_replacing_process_does_not_advertise() {
    let release =
        std::env::temp_dir().join(format!("lervo-core-restart-release-{}", std::process::id()));
    std::fs::write(&release, "current").unwrap();
    let resident = Resident::new("downgrade", &format!("@{}", release.display()));
    resident.list().await;
    assert!(
        resident
            .core
            .command("provider.list", Map::new())
            .await
            .is_ok()
    );
    std::fs::write(&release, "older").unwrap();
    resident.crash().await;
    // The new process is asked what it advertises, never sent a command on the ended one's word:
    // an older release ends the link on `provider.list`.
    let refused = resident
        .core
        .command("provider.list", Map::new())
        .await
        .unwrap_err();
    assert_eq!(refused.code, FailureCode::ApplicationUnavailable);
    assert_eq!(refused.reason, Some("command_unsupported"));
    resident.list().await;
    assert_eq!(resident.started(), 2);
    let _ = std::fs::remove_file(&release);
}

#[tokio::test]
async fn names_and_routes_an_unnamed_decoder_in_the_middle_of_its_turn() {
    // The process does not answer the workspace list the decoder asks before it opens, so the
    // decoder opens unnamed, and the delivered turn shows as the owner's message.
    let resident = Resident::new("in-place", "late-rooms");
    let mut decoder = resident.decoder();
    let (input, shown) = encoded(decoder.send_delivery(DELIVERED, "dlv_1").await);
    assert!(!input.is_empty(), "the decoder did not open");
    assert!(!shows_its_sender(&shown), "{shown:?}");
    let opened = resident.collected("decoder.open");
    assert_eq!(opened.len(), 1, "{opened:?}");
    assert!(opened[0].get("sessionId").is_none() && opened[0].get("deliveries").is_none());
    assert!(
        resident.collected("decoder.send")[0]
            .get("deliveryId")
            .is_none()
    );
    let unrouted = CoreReport::DecoderUnrouted {
        session_id: SESSION.to_owned(),
        generation: 1,
        named: false,
        reason: "advertisement_unknown",
    };
    assert_eq!(resident.reported(), std::slice::from_ref(&unrouted));

    // The session host's next check asks again, on its own time. Output that arrives once the
    // answer is recorded names the decoder on the process that holds its turn, and the turn's
    // end then delivers.
    assert!(!resident.core.follow_install().await);
    for _ in 0..500 {
        decoder.output(b"{}\n").await;
        if resident.collected("decoder.open").len() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let opened = resident.collected("decoder.open");
    assert_eq!(opened.len(), 2, "{opened:?}");
    assert_named_and_routed(&opened[1]);
    assert_eq!(resident.listed(), 2);
    let decoded = decoder.output(b"mention\n").await;
    assert_eq!(deliveries(&decoded), 1, "{decoded:?}");
    assert_eq!(resident.started(), 1);
    let rerouted = CoreReport::DecoderRerouted {
        session_id: SESSION.to_owned(),
        generation: 1,
    };
    assert_eq!(resident.reported(), [unrouted, rerouted]);
}

#[tokio::test]
async fn names_an_unnamed_decoder_before_its_next_turn_on_a_process_that_routes_nothing() {
    let resident = Resident::new("next-turn", "late-current");
    let mut decoder = resident.decoder();
    decoder.send("hi").await;
    resident.list().await;
    // A process that advertises `decoder.session` alone may replace a decoder it is told to
    // name, which would lose the running turn, so the decoder stays unnamed until the turn ends.
    decoder.output(b"{}\n").await;
    assert_eq!(resident.collected("decoder.open").len(), 1);
    assert!(
        decoder
            .output(b"finish\n")
            .await
            .contains(&Decoded::Status(SessionEvent::TurnFinished))
    );
    // The next turn opens it again, named, so the process records that turn's usage.
    decoder.send("again").await;
    let opened = resident.collected("decoder.open");
    assert_eq!(opened.len(), 2, "{opened:?}");
    assert!(opened[0].get("sessionId").is_none());
    assert_eq!(opened[1]["sessionId"], SESSION);
    assert!(opened[1].get("deliveries").is_none());
    // A named decoder stays open across turns.
    decoder.output(b"finish\n").await;
    decoder.send("third").await;
    assert_eq!(resident.collected("decoder.open").len(), 2);
    let unrouted = |named, reason| CoreReport::DecoderUnrouted {
        session_id: SESSION.to_owned(),
        generation: 1,
        named,
        reason,
    };
    assert_eq!(
        resident.reported(),
        [
            unrouted(false, "advertisement_unknown"),
            unrouted(true, "deliveries_unadvertised"),
        ]
    );
}

#[tokio::test]
async fn reports_why_a_decoder_opens_short_of_named_and_routed() {
    for (release, expected) in [
        ("older", Some((false, "session_unadvertised"))),
        ("current", Some((true, "deliveries_unadvertised"))),
        ("rooms", None),
    ] {
        let resident = Resident::new(&format!("reasons-{release}"), release);
        let (input, _) = resident.decoder().send("hi").await;
        assert!(!input.is_empty(), "{release}: the decoder did not open");
        let expected: Vec<CoreReport> = expected
            .into_iter()
            .map(|(named, reason)| CoreReport::DecoderUnrouted {
                session_id: SESSION.to_owned(),
                generation: 1,
                named,
                reason,
            })
            .collect();
        assert_eq!(resident.reported(), expected, "{release}");
        // An older release ends the link on a session's ID, so it never heard one.
        assert_eq!(resident.started(), 1, "{release}");
    }
}

#[tokio::test]
async fn a_transcript_page_names_the_run_that_answered_it() {
    // The session host reads again from the start when it changes (`transcript_read.rs`).
    let resident = Resident::new("pages", "rooms");
    let page = |offset| resident.core.transcript("wsp_1", None, None, offset, 500);
    let first = page(0).await.unwrap().answered_by;
    assert!(first.is_some());
    assert_eq!(page(1).await.unwrap().answered_by, first);
    resident.crash().await;
    let replaced = page(1).await.unwrap().answered_by;
    assert!(replaced.is_some());
    assert_ne!(replaced, first);
}

#[tokio::test]
async fn a_transcript_page_names_what_its_request_asked_of_one_run() {
    // The first list fails, so the first page is asked without what the process advertises, and
    // the list that succeeds before the second page changes how the same run counts the items.
    let resident = Resident::new("asked", "late-holds");
    let page = |offset| resident.core.transcript("wsp_1", None, None, offset, 500);
    let first = page(0).await.unwrap().answered_by.unwrap();
    resident.list().await;
    let second = page(1).await.unwrap().answered_by.unwrap();
    assert_eq!(second.run, first.run);
    assert!(first.asked.is_empty());
    assert_eq!(second.asked, ["peerOrigin", "heldAnswers"]);
}

#[tokio::test]
async fn asks_once_for_the_decoders_that_open_together() {
    let resident = Resident::new("together", "rooms");
    let (mut first, mut second, mut third) =
        (resident.decoder(), resident.decoder(), resident.decoder());
    tokio::join!(first.send("hi"), second.send("hi"), third.send("hi"));
    let opened = resident.collected("decoder.open");
    assert_eq!(opened.len(), 3, "{opened:?}");
    opened.iter().for_each(assert_named_and_routed);
    assert_eq!(resident.listed(), 1);
    assert_eq!(resident.started(), 1);
}

#[tokio::test]
async fn decodes_output_again_when_its_process_ends_before_answering() {
    // Before, the output that waited on a process that ended was replaced by the notice
    // `core_link_unavailable`, and a turn's end or an agent's answer in it was lost. The
    // conversation indexes of 2026-11-30 hold 11 such notices between 02:26Z and 03:05Z.
    let resident = Resident::new("in-flight", "rooms");
    resident.list().await;
    let mut decoder = resident.decoder();
    decoder.send_delivery(DELIVERED, "dlv_1").await;
    let decoded = decoder.output(b"die\n").await;
    assert_eq!(resident.started(), 2);
    // The new process knows nothing of the last decoder, so what it showed may no longer hold;
    // no line was cut, so no output was lost.
    assert!(
        matches!(
            decoded[..],
            [
                Decoded::Reset { lost: false },
                Decoded::Conversation(Input::Start { .. }),
                Decoded::Conversation(Input::Delta { .. }),
                Decoded::Conversation(Input::Finish)
            ]
        ),
        "{decoded:?}"
    );
    // The decoder opened again on the new process, named and routed, and the turn still ends.
    let opened = resident.collected("decoder.open");
    assert_eq!(opened.len(), 2, "{opened:?}");
    assert_named_and_routed(&opened[1]);
    assert_eq!(deliveries(&decoder.output(b"mention\n").await), 1);
}

#[tokio::test]
async fn asks_a_process_that_failed_an_asking_only_once_for_its_decoders() {
    let resident = Resident::new("failed-asking", "late-rooms");
    let (mut first, mut second, mut third) =
        (resident.decoder(), resident.decoder(), resident.decoder());
    // The ones that waited on the failed asking open unnamed without asking again.
    tokio::join!(first.send("hi"), second.send("hi"), third.send("hi"));
    assert_eq!(resident.listed(), 1);
    // A decoder that opens later does not ask that process either: the check does.
    let (input, _) = resident.decoder().send("hi").await;
    assert!(!input.is_empty(), "the decoder did not open");
    assert_eq!(resident.listed(), 1);
    let reported = resident.reported();
    assert_eq!(reported.len(), 4, "{reported:?}");
    assert!(reported.iter().all(|report| matches!(
        report,
        CoreReport::DecoderUnrouted {
            named: false,
            reason: "advertisement_unknown",
            ..
        }
    )));
    // A command still asks, because it cannot go on without the answer.
    assert!(
        resident
            .core
            .command("provider.list", Map::new())
            .await
            .is_ok()
    );
    assert_eq!(resident.listed(), 2);
}

#[tokio::test]
async fn says_output_may_be_lost_when_its_process_ends_inside_a_line() {
    let resident = Resident::new("mid-line", "rooms");
    resident.list().await;
    let mut decoder = resident.decoder();
    decoder.send("hi").await;
    // The process holds the line's start; the one that replaces it never sees it.
    assert!(
        !decoder
            .output(b"{\"type\":")
            .await
            .contains(&Decoded::Reset { lost: true })
    );
    let decoded = decoder.output(b"die\n").await;
    assert_eq!(resident.started(), 2);
    assert_eq!(
        decoded.first(),
        Some(&Decoded::Reset { lost: true }),
        "{decoded:?}"
    );
    // Only the first answer after the open says so.
    assert!(
        !decoder
            .output(b"ok\n")
            .await
            .iter()
            .any(|decoded| matches!(decoded, Decoded::Reset { .. }))
    );
}
