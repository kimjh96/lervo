//! The decoder for the scripted providers.

use std::time::{SystemTime, UNIX_EPOCH};

use lervo_session_core::ports::{Decoded, Failure, StreamDecoder};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};

use crate::plays::{self, Event};
use crate::providers::{STOP_LINE, TURN_END};

/// Decodes the scripted providers: each reply starts a turn with the user's message and a
/// streaming agent message, each output line extends it, and the turn-end line completes it. A
/// reply that names a play streams nothing of its own: the play's lines say what the turn shows. A
/// stopped turn ends with the `turn_stopped` notice, as the Claude decoder's does.
#[derive(Default)]
pub struct ScriptDecoder {
    /// Bytes after the last complete line.
    partial: Vec<u8>,
    in_turn: bool,
    stopping: bool,
}

impl StreamDecoder for ScriptDecoder {
    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        let now = now_ms();
        self.in_turn = true;
        let mut decoded = vec![
            Decoded::Status(SessionEvent::TurnStarted),
            Decoded::Conversation(Input::Item {
                content: Content::UserMessage {
                    text: text.to_owned(),
                    images: None,
                },
                created_at_ms: now,
            }),
        ];
        if plays::named(text).is_none() {
            decoded.push(Decoded::Conversation(Input::Start {
                content: Content::AgentMessage(String::new()),
                created_at_ms: now,
            }));
        }
        (format!("{text}\n").into_bytes(), decoded)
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
            } else if let Some(event) = Event::read(line) {
                decoded.push(Decoded::Conversation(event.input(now_ms())));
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
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_play_shows_only_what_its_lines_say() {
        let mut decoder = ScriptDecoder::default();
        let (_, sent) = decoder.send("play tools 0").await;
        assert_eq!(sent.len(), 2);
        let line = Event::Say("Done.".to_owned()).line();
        let decoded = decoder.output(format!("{line}\n").as_bytes()).await;
        assert!(matches!(
            &decoded[..],
            [Decoded::Conversation(Input::Item {
                content: Content::AgentMessage(text),
                ..
            })] if text == "Done."
        ));
    }

    #[tokio::test]
    async fn any_other_reply_streams_its_answer() {
        let mut decoder = ScriptDecoder::default();
        let (_, sent) = decoder.send("Hello").await;
        assert!(matches!(
            sent.last(),
            Some(Decoded::Conversation(Input::Start { .. }))
        ));
        let decoded = decoder.output(b"Hello\n").await;
        assert_eq!(
            decoded,
            [Decoded::Conversation(Input::Delta("Hello\n".to_owned()))]
        );
    }
}
