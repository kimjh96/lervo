//! Reading the provider's output from a resident process under load (pli_eaaa1a59): the session
//! host waits for a late answer instead of dropping what it decoded, and a stretch of slow or
//! failed reading shows one notice, not one per chunk.

// A failing setup step should stop the test at once, so this test file may unwrap.
#![allow(clippy::unwrap_used)]
#![cfg(unix)]

use std::time::Duration;

use lervo_core_link::{CoreLink, OutputPatience};
use lervo_session_core::ports::{ConversationMode, Core, Decoded, Launch, StreamDecoder};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};

/// The stand-in resident process, which answers "slow" after 0.4 s, and "stuck" and "late", a
/// turn's end, after 1 s.
fn core(most: Duration) -> CoreLink {
    let path = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    CoreLink::new(path, vec!["current".to_owned()])
        .unwrap()
        .with_output_patience(OutputPatience {
            slow: Duration::from_millis(200),
            most,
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

#[tokio::test]
async fn shows_one_failure_for_a_stretch_of_answers_that_never_come_in_time() {
    let core = core(Duration::from_millis(300));
    let mut decoder = core.decoder(&launch());
    // A late answer is kept, so its read shows nothing yet.
    assert_eq!(
        shown(&decoder.output(b"stuck\n").await),
        (Vec::new(), false)
    );
    // The next read waits for it within its own budget, and then counts it lost.
    let (first, lost) = shown(&decoder.output(b"stuck\n").await);
    assert_eq!(first, ["core_decoding_failed"]);
    assert!(lost);
    // A second loss in the same stretch still resets, without a second notice.
    let (second, lost) = shown(&decoder.output(b"stuck\n").await);
    assert!(second.is_empty(), "{second:?}");
    assert!(lost);
}

/// Whether `decoded` holds a turn's end.
fn ends_turn(decoded: &[Decoded]) -> bool {
    decoded
        .iter()
        .any(|item| matches!(item, Decoded::Status(SessionEvent::TurnFinished)))
}

#[tokio::test]
async fn keeps_a_turn_end_that_answers_after_its_read_stopped_waiting() {
    let core = core(Duration::from_millis(300));
    let mut decoder = core.decoder(&launch());
    // The read gives up without a notice or a reset: the answer still comes.
    let (shown_now, lost) = shown(&decoder.output(b"late\n").await);
    assert!(shown_now.is_empty() && !lost, "{shown_now:?}");
    tokio::time::timeout(Duration::from_secs(5), decoder.late())
        .await
        .expect("the late answer comes");
    let decoded = decoder.output(b"").await;
    assert!(ends_turn(&decoded), "{decoded:?}");
    assert_eq!(
        shown(&decoded),
        (vec!["core_decoding_slow".to_owned()], false)
    );
    // Nothing else waits.
    assert!(
        tokio::time::timeout(Duration::from_millis(200), decoder.late())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn reads_a_late_answer_before_the_output_after_it() {
    let core = core(Duration::from_millis(600));
    let mut decoder = core.decoder(&launch());
    assert!(decoder.output(b"late\n").await.is_empty());
    tokio::time::sleep(Duration::from_secs(1)).await;
    let decoded = decoder.output(b"slow\n").await;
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
    assert!(end.is_some() && end < words, "{decoded:?}");
}
