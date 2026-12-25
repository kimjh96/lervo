//! A line of the session host's own while the provider's text streams.

use std::sync::Arc;

use lervo_session_core::ports::{Decoded, StreamDecoder};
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
    let line = Command::Notice {
        code: "command_outgrew_memory".to_owned(),
        parameters: std::collections::BTreeMap::new(),
        created_at_ms: None,
    };
    assert!(handle.send(line).await);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    std::fs::write(&gate, "").unwrap();
    let stored = || {
        let files = std::fs::read_dir(directory.path().join("indexes/ses_1"));
        let files = files.into_iter().flatten().flatten();
        let texts = files.filter_map(|file| std::fs::read(file.path()).ok());
        let texts: Vec<_> = texts
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
            .collect();
        texts.concat()
    };
    until("the line is stored", || {
        stored().contains("command_outgrew_memory")
    })
    .await;
    let stored = stored();
    let whole = stored.find("Half of it and the rest.");
    assert!(whole.is_some(), "the text is whole");
    assert!(whole < stored.find("command_outgrew_memory"));
}
