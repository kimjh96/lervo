//! Reading the provider's output from a resident process under load (pli_eaaa1a59): the session
//! host waits for a late answer instead of dropping what it decoded, and a stretch of slow or
//! failed reading shows one notice, not one per chunk.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use std::time::Duration;

use lervo_core_link::{CoreLink, LinkDecoder, OutputPatience};
use lervo_session_core::ports::{ConversationMode, Core, Decoded, Launch, StreamDecoder};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};

/// The stand-in resident process, which answers "slow" after 0.4 s, "stuck" and "late", a turn's
/// end, after 1 s, and fails "broken" at once. A turn whose output was lost ends after 0.3 s of
/// quiet.
fn core(most: Duration) -> CoreLink {
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    CoreLink::new(path, vec!["current".to_owned()])
        .unwrap()
        .with_output_patience(OutputPatience {
            slow: Duration::from_millis(200),
            most,
            quiet: Duration::from_millis(300),
        })
}

fn launch() -> Launch {
    Launch {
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
    }
}

/// The notice codes and the agent's words among `decoded`, in order, and whether output was lost.
fn shown(decoded: &[Decoded]) -> (Vec<String>, bool) {
    let mut seen = Vec::new();
    let mut lost = false;
    for item in decoded {
        match item {
            Decoded::Conversation(Input::Item { content, .. }) => match content {
                Content::LervoNotice { code, .. } => seen.push(code.clone()),
                Content::AgentMessage(text) => seen.push(format!("says {text}")),
                _ => {}
            },
            Decoded::Reset { lost: true } => lost = true,
            _ => {}
        }
    }
    (seen, lost)
}

#[tokio::test]
async fn waits_for_a_late_answer_and_says_once_that_reading_was_slow() {
    let core = core(Duration::from_secs(10));
    let mut decoder = core.decoder(&launch());
    // The first slow answer is kept whole and told once; the next one in the stretch is not told.
    assert_eq!(
        shown(&decoder.output(b"slow\n").await),
        (
            vec!["says slow".to_owned(), "core_decoding_slow".to_owned()],
            false
        )
    );
    assert_eq!(
        shown(&decoder.output(b"slow\n").await),
        (vec!["says slow".to_owned()], false)
    );
}

/// Whether `decoded` holds a turn's end.
fn ends_turn(decoded: &[Decoded]) -> bool {
    decoded
        .iter()
        .any(|item| matches!(item, Decoded::Status(SessionEvent::TurnFinished)))
}

/// What the decoder reads without new output each time something waits, until `done`. Nothing
/// coming within 5 s fails the test.
async fn read_waiting(
    decoder: &mut LinkDecoder,
    done: impl Fn(&[Decoded]) -> bool,
) -> Vec<Decoded> {
    let mut all = Vec::new();
    for _ in 0..5 {
        if done(&all) {
            break;
        }
        tokio::time::timeout(Duration::from_secs(5), decoder.late())
            .await
            .unwrap();
        all.extend(decoder.output(b"").await);
    }
    all
}

#[tokio::test]
async fn shows_one_failure_for_a_stretch_of_lost_output() {
    let core = core(Duration::from_millis(300));
    let mut decoder = core.decoder(&launch());
    let (first, lost) = shown(&decoder.output(b"broken\n").await);
    assert_eq!(first, ["core_decoding_failed"]);
    assert!(lost);
    // A second loss in the same stretch still resets, without a second notice.
    let (second, lost) = shown(&decoder.output(b"broken\n").await);
    assert!(second.is_empty(), "{second:?}");
    assert!(lost);
}

#[tokio::test]
async fn keeps_a_turn_end_that_answers_after_its_read_stopped_waiting() {
    let core = core(Duration::from_millis(300));
    let mut decoder = core.decoder(&launch());
    // The read gives up without a notice or a reset: the answer still comes.
    let (shown_now, lost) = shown(&decoder.output(b"late\n").await);
    assert!(shown_now.is_empty() && !lost, "{shown_now:?}");
    let decoded = read_waiting(&mut decoder, ends_turn).await;
    assert!(ends_turn(&decoded), "{decoded:?}");
    assert_eq!(
        shown(&decoded),
        (vec!["core_decoding_slow".to_owned()], false)
    );
    // Nothing else waits.
    assert!(
        tokio::time::timeout(Duration::from_millis(500), decoder.late())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn reads_a_late_answer_before_the_output_sent_after_it() {
    let core = core(Duration::from_millis(300));
    let mut decoder = core.decoder(&launch());
    // Output arrives before the late answer to the turn's end; neither is dropped.
    assert!(decoder.output(b"late\n").await.is_empty());
    let mut decoded = decoder.output(b"slow\n").await;
    let said = |all: &[Decoded]| shown(all).0.contains(&"says slow".to_owned());
    decoded.extend(read_waiting(&mut decoder, said).await);
    let end = decoded
        .iter()
        .position(|item| matches!(item, Decoded::Status(SessionEvent::TurnFinished)));
    let words = decoded.iter().position(|item| {
        matches!(
            item,
            Decoded::Conversation(Input::Item {
                content: Content::AgentMessage(_),
                ..
            })
        )
    });
    assert!(
        end.is_some() && words.is_some() && end < words,
        "{decoded:?}"
    );
    assert!(!shown(&decoded).1, "nothing was lost: {decoded:?}");
}

#[tokio::test]
async fn ends_a_turn_whose_output_was_lost_once_its_provider_stays_quiet() {
    let core = core(Duration::from_millis(300));
    let mut decoder = core.decoder(&launch());
    let (_, started) = decoder.send("go").await;
    assert!(
        started
            .iter()
            .any(|item| matches!(item, Decoded::Status(SessionEvent::TurnStarted)))
    );
    let (lost_now, lost) = shown(&decoder.output(b"broken\n").await);
    assert_eq!(lost_now, ["core_decoding_failed"]);
    assert!(lost);
    let decoded = read_waiting(&mut decoder, ends_turn).await;
    assert_eq!(decoded.len(), 1, "{decoded:?}");
    assert!(ends_turn(&decoded), "{decoded:?}");
    // The turn ended, so nothing more waits.
    assert!(
        tokio::time::timeout(Duration::from_millis(500), decoder.late())
            .await
            .is_err()
    );
}

/// A lost answer leaves open whether the turn ended, for as long as the provider keeps writing. On
/// 2026-12-25 that held a session host to its old program for hours (pli_6acfaeae), so the doubt
/// goes to the next program, which ends the turn once its provider stays quiet.
#[tokio::test]
async fn a_turn_whose_output_was_lost_goes_on_in_the_next_program() {
    let core = core(Duration::from_millis(300));
    let mut decoder = core.decoder(&launch());
    decoder.send("go").await;
    assert!(decoder.carry().is_ok(), "a turn alone holds nothing");
    assert!(shown(&decoder.output(b"broken\n").await).1);
    let carried = decoder.carry();
    assert!(carried.is_ok(), "{carried:?}");
    let mut next = core.carried_decoder(carried.unwrap()).unwrap();
    // It still writes, so the turn is not over.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!ends_turn(&next.output(b"more\n").await));
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!ends_turn(&next.output(b"").await));
    let decoded = read_waiting(&mut next, ends_turn).await;
    assert!(ends_turn(&decoded), "{decoded:?}");
}

/// The next program would read the rest of a line without its start.
#[tokio::test]
async fn lost_output_that_ends_inside_a_line_stays_until_the_line_ends() {
    let core = core(Duration::from_millis(300));
    let mut decoder = core.decoder(&launch());
    decoder.send("go").await;
    assert!(shown(&decoder.output(b"broken\nhalf").await).1);
    assert_eq!(decoder.carry(), Err("line_open"));
    decoder.output(b" and the rest\n").await;
    let carried = decoder.carry();
    assert!(carried.is_ok(), "{carried:?}");
}

#[tokio::test]
async fn reads_again_in_order_what_a_process_that_ended_had_not_answered() {
    let starts = std::env::temp_dir().join(format!("lervo-gone-starts-{}", std::process::id()));
    let gone = starts.with_extension("gone");
    let outputs = starts.with_extension("outputs");
    let clean = || {
        for file in [&starts, &gone, &outputs] {
            let _ = std::fs::remove_file(file);
        }
    };
    clean();
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    let core = CoreLink::new(
        path,
        vec![
            "current".to_owned(),
            String::new(),
            starts.display().to_string(),
        ],
    )
    .unwrap()
    .with_output_patience(OutputPatience {
        slow: Duration::from_millis(200),
        most: Duration::from_millis(300),
        quiet: Duration::from_millis(300),
    });
    let mut decoder = core.decoder(&launch());
    // "gone" waits past its read and its process ends without answering; "slow" was sent behind
    // it. Both are read again on the process that starts next, in the order they were sent, and
    // neither twice (Orin on #1184).
    let mut decoded = decoder.output(b"gone\n").await;
    decoded.extend(decoder.output(b"slow\n").await);
    let both = |all: &[Decoded]| {
        let words = shown(all).0;
        words.contains(&"says gone".to_owned()) && words.contains(&"says slow".to_owned())
    };
    decoded.extend(read_waiting(&mut decoder, both).await);
    let words: Vec<String> = shown(&decoded)
        .0
        .into_iter()
        .filter(|word| word.starts_with("says "))
        .collect();
    assert_eq!(words, ["says gone", "says slow"], "{decoded:?}");
    // The process that starts next decodes each once, in order: "slow" never goes to it alone
    // before "gone", so the core's records count neither twice (Bora, pli_c5e7a618).
    let received = std::fs::read_to_string(&outputs).unwrap();
    let started = std::fs::read_to_string(&starts).unwrap();
    let pids: Vec<&str> = started.lines().collect();
    let next: Vec<&str> = received
        .lines()
        .filter_map(|line| line.split_once(' '))
        .filter(|(pid, _)| Some(pid) == pids.last())
        .map(|(_, data)| data)
        .collect();
    assert_eq!(next, ["Z29uZQo=", "c2xvdwo="], "{received}");
    clean();
}

#[tokio::test]
async fn reads_what_an_ended_process_left_before_a_message_and_opens_once() {
    let starts = std::env::temp_dir().join(format!("lervo-resend-starts-{}", std::process::id()));
    let reports = starts.with_extension("reports");
    let clean = || {
        for extension in ["", "gone", "outputs", "reports"] {
            let _ = std::fs::remove_file(if extension.is_empty() {
                starts.clone()
            } else {
                starts.with_extension(extension)
            });
        }
    };
    clean();
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    let core = CoreLink::new(
        path,
        vec![
            "current".to_owned(),
            reports.display().to_string(),
            starts.display().to_string(),
        ],
    )
    .unwrap()
    .with_output_patience(OutputPatience {
        slow: Duration::from_millis(200),
        most: Duration::from_millis(300),
        quiet: Duration::from_millis(300),
    });
    let mut decoder = core.decoder(&launch());
    // "gone" waits past its read, and its process ends without answering while the session rests.
    let mut decoded = decoder.output(b"gone\n").await;
    tokio::time::sleep(Duration::from_millis(1_000)).await;
    // The owner's message goes out after "gone" is read again on the next process, on the decoder
    // that opens for both, so the message's turn is not lost to a second opening (Bora,
    // pli_2466513e).
    let (bytes, sent) = decoder.send("hi").await;
    decoded.extend(sent);
    decoded.extend(decoder.output(b"").await);
    assert_eq!(bytes, b"hi\n");
    let words = shown(&decoded).0;
    assert!(words.contains(&"says gone".to_owned()), "{decoded:?}");
    let opens = std::fs::read_to_string(&reports)
        .unwrap()
        .lines()
        .filter(|line| line.contains("\"decoder.open\""))
        .count();
    // Once on the process that ended, and once on the next one.
    assert_eq!(opens, 2, "{}", std::fs::read_to_string(&reports).unwrap());
    let (_, still) = decoder.send("again").await;
    assert!(
        !shown(&still).0.contains(&"says gone".to_owned()),
        "{still:?}"
    );
    clean();
}
