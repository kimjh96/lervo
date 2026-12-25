//! A message that was stopped before the provider had it, while later words lift the stop.

use std::path::Path;
use std::sync::{Arc, Mutex};

use lervo_session_core::ports::{Decoded, Launch, StreamDecoder};
use tokio::sync::Notify;

use super::{answer, running, says, started, until};
use crate::native::FirstInput;
use crate::turns::Turns;

/// Notes each message the core is asked to encode, and holds `held words` until `release`.
#[derive(Clone, Default)]
struct Asked {
    asked: Arc<Mutex<Vec<String>>>,
    release: Arc<Notify>,
}

impl StreamDecoder for Asked {
    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        self.asked.lock().unwrap().push(text.to_owned());
        if text == "held words" {
            self.release.notified().await;
        }
        (format!("{text}\n").into_bytes(), Vec::new())
    }

    async fn output(&mut self, _bytes: &[u8]) -> Vec<Decoded> {
        Vec::new()
    }
}

/// A provider that keeps what it is given in `file`, and shows it, so its output stays open.
fn keeping(file: &Path) -> Launch {
    running("exec tee \"$0\"", file)
}

/// Words that lift a stop lift it only for themselves: a message that arrived before the stop is
/// not written, and the core is not asked for it (core link, "Turns the core starts").
#[cfg(unix)]
#[tokio::test]
async fn writes_no_message_stopped_after_it_arrived_once_later_words_lifted_the_stop() {
    let directory = tempfile::tempdir().unwrap();
    let kept = directory.path().join("kept");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let decoder = Asked::default();
    let handle = started(
        directory.path(),
        &keeping(&kept),
        decoder.clone(),
        &turns,
        FirstInput::Other,
    );
    let waiting = turns.arrived();
    assert!(turns.stop("ses_1"));
    let next = turns.go_on("ses_1");
    let refused = answer(says(&handle, "stopped words", waiting).await).await;
    assert!(refused.contains("application_timeout"), "{refused}");
    let sent = answer(says(&handle, "next words", next.arrived).await).await;
    assert!(sent.contains("session.sent"), "{sent}");
    assert_eq!(*decoder.asked.lock().unwrap(), ["next words"]);
    until("the provider has the next words", || {
        std::fs::read_to_string(&kept).is_ok_and(|text| text == "next words\n")
    })
    .await;
}

/// A stop while the core encodes the message holds for it when the core answers, although later
/// words lifted the stop meanwhile.
#[cfg(unix)]
#[tokio::test]
async fn writes_no_message_stopped_while_the_core_encoded_it() {
    let directory = tempfile::tempdir().unwrap();
    let kept = directory.path().join("kept");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let decoder = Asked::default();
    let handle = started(
        directory.path(),
        &keeping(&kept),
        decoder.clone(),
        &turns,
        FirstInput::Other,
    );
    let held = says(&handle, "held words", turns.arrived()).await;
    until("the core is asked", || {
        !decoder.asked.lock().unwrap().is_empty()
    })
    .await;
    assert!(turns.stop("ses_1"));
    let next = turns.go_on("ses_1");
    decoder.release.notify_one();
    let refused = answer(held).await;
    assert!(refused.contains("application_timeout"), "{refused}");
    let sent = answer(says(&handle, "next words", next.arrived).await).await;
    assert!(sent.contains("session.sent"), "{sent}");
    until("the provider has the next words", || {
        std::fs::read_to_string(&kept).is_ok_and(|text| text == "next words\n")
    })
    .await;
}

/// The owner's first instruction keeps the mark it took when it arrived: a stop while the session
/// was prepared holds for it after later words lifted the stop.
#[cfg(unix)]
#[tokio::test]
async fn writes_no_first_instruction_stopped_while_the_session_was_prepared() {
    let directory = tempfile::tempdir().unwrap();
    let kept = directory.path().join("kept");
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let decoder = Asked::default();
    let mut launch = keeping(&kept);
    launch.initial_input = Some("first words".to_owned());
    let first = FirstInput::Owner {
        arrived: turns.arrived(),
    };
    assert!(turns.stop("ses_1"));
    let next = turns.go_on("ses_1");
    let handle = started(directory.path(), &launch, decoder.clone(), &turns, first);
    let sent = answer(says(&handle, "next words", next.arrived).await).await;
    assert!(sent.contains("session.sent"), "{sent}");
    assert_eq!(*decoder.asked.lock().unwrap(), ["next words"]);
    until("the provider has the next words", || {
        std::fs::read_to_string(&kept).is_ok_and(|text| text == "next words\n")
    })
    .await;
}
