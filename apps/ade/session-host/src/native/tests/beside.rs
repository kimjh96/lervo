//! A line of the session host's own while the provider's text streams.

use std::path::Path;
use std::sync::Arc;

use lervo_session_core::ports::{Decoded, StreamDecoder};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};

use super::{running, started, until};
use crate::native::FirstInput;
use crate::session::Command;
use crate::turns::Turns;

/// Streams each piece the provider writes as text, and ends the text at a full stop.
struct Speaks;

impl StreamDecoder for Speaks {
    async fn send(&mut self, _: &str) -> (Vec<u8>, Vec<Decoded>) {
        (Vec::new(), Vec::new())
    }

    async fn output(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        let text = String::from_utf8_lossy(bytes).into_owned();
        let mut inputs = Vec::new();
        if text.starts_with("Half") {
            inputs.push(Input::Start {
                content: Content::AgentMessage(String::new()),
                created_at_ms: 0,
            });
        }
        let ends = text.ends_with('.');
        inputs.push(Input::Delta(text));
        inputs.extend(ends.then_some(Input::Finish));
        inputs.into_iter().map(Decoded::Conversation).collect()
    }
}

/// Streams a text the provider starts, and ends the turn without ever ending the text.
struct CutOff;

impl StreamDecoder for CutOff {
    async fn send(&mut self, _: &str) -> (Vec<u8>, Vec<Decoded>) {
        (Vec::new(), Vec::new())
    }

    async fn output(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        let text = String::from_utf8_lossy(bytes).into_owned();
        if text == "over" {
            return vec![Decoded::Status(SessionEvent::TurnFinished)];
        }
        vec![
            Decoded::Status(SessionEvent::TurnStarted),
            Decoded::Conversation(Input::Start {
                content: Content::AgentMessage(String::new()),
                created_at_ms: 0,
            }),
            Decoded::Conversation(Input::Delta(text)),
        ]
    }
}

fn line() -> Command {
    Command::Notice {
        code: "command_outgrew_memory".to_owned(),
        parameters: std::collections::BTreeMap::new(),
        created_at_ms: None,
    }
}

/// What the session's index holds.
fn stored(directory: &Path) -> String {
    let files = std::fs::read_dir(directory.join("indexes/ses_1"));
    let files = files.into_iter().flatten().flatten();
    let texts = files.filter_map(|file| std::fs::read(file.path()).ok());
    let texts: Vec<_> = texts
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .collect();
    texts.concat()
}

/// A command in the background can be ended while the agent speaks. Its line comes after the text
/// the agent was saying, and the text is whole.
#[cfg(unix)]
#[tokio::test]
async fn a_line_does_not_cut_the_text_that_streams() {
    let directory = tempfile::tempdir().unwrap();
    let gate = directory.path().join("rest");
    let script = "printf 'Half of it'; touch \"$0.said\"; \
                  while [ ! -e \"$0\" ]; do sleep 0.02; done; printf ' and the rest.'; exec cat";
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let first = FirstInput::Owner {
        arrived: turns.arrived(),
    };
    let handle = started(
        directory.path(),
        &running(script, &gate),
        Speaks,
        &turns,
        first,
    );
    let said = directory.path().join("rest.said");
    until("the text starts", || said.exists()).await;
    // The actor reads what was written before it hears the line.
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert!(handle.send(line()).await);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    std::fs::write(&gate, "").unwrap();
    let stored = || stored(directory.path());
    until("the line is stored", || {
        stored().contains("command_outgrew_memory")
    })
    .await;
    let stored = stored();
    let whole = stored.find("Half of it and the rest.");
    assert!(whole.is_some(), "the text is whole");
    assert!(whole < stored.find("command_outgrew_memory"));
}

/// A core process that ends while a text streams never says the text's end. The end of the turn
/// closes the text, so it is stored, and so is what waited for it, in order.
#[cfg(unix)]
#[tokio::test]
async fn a_turn_that_ends_closes_the_text_that_streams() {
    let directory = tempfile::tempdir().unwrap();
    let gate = directory.path().join("rest");
    let script = "printf 'Half of it'; \
                  while [ ! -e \"$0\" ]; do sleep 0.02; done; printf 'over'; exec cat";
    let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let first = FirstInput::Owner {
        arrived: turns.arrived(),
    };
    let handle = started(
        directory.path(),
        &running(script, &gate),
        CutOff,
        &turns,
        first,
    );
    // The turn runs and the text is open from the same read.
    until("the turn starts", || !turns.running().is_empty()).await;
    assert!(handle.send(line()).await);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    std::fs::write(&gate, "").unwrap();
    until("the end of the turn is stored", || {
        stored(directory.path()).contains("turn_ended")
    })
    .await;
    let stored = stored(directory.path());
    let text = stored.find("Half of it");
    let line = stored.find("command_outgrew_memory");
    assert!(text.is_some(), "the text is stored");
    assert!(text < line, "the line comes after the text");
    assert!(line < stored.find("turn_ended"));
}
