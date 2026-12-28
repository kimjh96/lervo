//! The decoder for the scripted providers.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use lervo_session_core::ports::{Decoded, Failure, OwnerMessage, SentImage, StreamDecoder};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};

use crate::images::marks;
use crate::providers::{STOP_LINE, TURN_END};

/// A reply that starts with these words is held for `HELD_FOR` before it reaches the provider, as
/// on a busy Mac, so the interface can be seen while it sends.
pub const HELD_SEND: &str = "Send this while the Mac is busy";
/// How long a held reply waits: longer than a capture stays open after its scene reports.
pub const HELD_FOR: Duration = Duration::from_secs(60);

/// Decodes the scripted providers: each reply starts a turn with the user's message and a
/// streaming agent message, each output line extends it, and the turn-end line completes it. A
/// stopped turn ends with the `turn_stopped` notice, as the Claude decoder's does.
#[derive(Default)]
pub struct ScriptDecoder {
    /// Bytes after the last complete line.
    partial: Vec<u8>,
    in_turn: bool,
    stopping: bool,
}

impl ScriptDecoder {
    /// The provider's line for a reply of `text`, and the turn it starts, with the marks of its
    /// images.
    fn turn(&mut self, text: &str, images: Option<String>) -> (Vec<u8>, Vec<Decoded>) {
        let now = now_ms();
        self.in_turn = true;
        (
            format!("{text}\n").into_bytes(),
            vec![
                Decoded::Status(SessionEvent::TurnStarted),
                Decoded::Conversation(Input::Item {
                    content: Content::UserMessage {
                        text: text.to_owned(),
                        images,
                    },
                    created_at_ms: now,
                }),
                Decoded::Conversation(Input::Start {
                    content: Content::AgentMessage(String::new()),
                    created_at_ms: now,
                }),
            ],
        )
    }
}

impl StreamDecoder for ScriptDecoder {
    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        self.turn(text, None)
    }

    async fn send_message(
        &mut self,
        text: &str,
        images: &[SentImage],
        _: &OwnerMessage,
    ) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        let marks = marks(images)?;
        if text.starts_with(HELD_SEND) {
            tokio::time::sleep(HELD_FOR).await;
        }
        Ok(self.turn(text, marks))
    }

    async fn output(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        self.partial.extend_from_slice(bytes);
        let Some(end) = self.partial.iter().rposition(|byte| *byte == b'\n') else {
            return Vec::new();
        };
        let complete: Vec<u8> = self.partial.drain(..=end).collect();
        let text = String::from_utf8_lossy(&complete);
        let mut decoded = Vec::new();
        for line in text.split_inclusive('\n') {
            if line.trim_end() == TURN_END {
                decoded.push(Decoded::Conversation(Input::Finish));
                if std::mem::take(&mut self.stopping) {
                    decoded.push(Decoded::Conversation(Input::Item {
                        content: Content::LervoNotice {
                            code: "turn_stopped".to_owned(),
                            parameters: Default::default(),
                        },
                        created_at_ms: now_ms(),
                    }));
                }
                self.in_turn = false;
                decoded.push(Decoded::Status(SessionEvent::TurnFinished));
            } else {
                decoded.push(Decoded::Conversation(Input::Delta(line.to_owned())));
            }
        }
        decoded
    }

    async fn interrupt(&mut self) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        if !self.in_turn {
            return Ok((Vec::new(), Vec::new()));
        }
        self.stopping = true;
        Ok((format!("{STOP_LINE}\n").into_bytes(), Vec::new()))
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

#[cfg(test)]
#[path = "../../tests/unit/interface/decoder.rs"]
mod tests;
