//! An image the session host could not keep: its message still goes, and the diagnostics log says
//! why the image will not show.

use lervo_session_core::ports::{Decoded, Failure, OwnerMessage, SentImage, StreamDecoder};
use lervo_session_protocol::Identifier;
use tokio::sync::mpsc;

use super::{answer, recorded, running, until};
use crate::diagnostics::Diagnostics;
use crate::native::FirstInput;
use crate::session::{Command, Reply};
use crate::subscriber::Output;
use crate::turns::Turns;

/// The log's size limit, which one entry stays far below.
const LOG_BYTES: u64 = 65_536;

/// A core that takes a message with images.
struct TakesImages;

impl StreamDecoder for TakesImages {
    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        (format!("{text}\n").into_bytes(), Vec::new())
    }

    async fn send_message(
        &mut self,
        text: &str,
        _images: &[SentImage],
        _message: &OwnerMessage,
    ) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        Ok(self.send(text).await)
    }

    async fn output(&mut self, _bytes: &[u8]) -> Vec<Decoded> {
        Vec::new()
    }
}

#[tokio::test]
async fn records_an_image_it_could_not_keep_and_sends_its_message() {
    let directory = tempfile::tempdir().unwrap();
    let log = directory.path().join("diagnostics.log");
    let turns = std::sync::Arc::new(Turns::open(directory.path().join("turns.json")).0);
    let handle = recorded(
        directory.path(),
        &running("exec cat", directory.path()),
        TakesImages,
        &turns,
        FirstInput::Other,
        Diagnostics::open(log.clone(), LOG_BYTES),
    );
    // A folder where the image is first written.
    std::fs::create_dir(directory.path().join("indexes/ses_1/image.staged")).unwrap();
    let (sender, answers) = mpsc::unbounded_channel();
    let message = Command::Send {
        request: Identifier::try_from("req_1").unwrap(),
        text: "look at this".to_owned(),
        images: vec![SentImage {
            media_type: "image/png".to_owned(),
            data: "iVBO".to_owned(),
        }],
        message_id: None,
        arrived: turns.arrived(),
        pressed_at_ms: 0,
        reply: Reply::new(&Output::new(1, sender)),
    };
    assert!(handle.send(message).await);
    let sent = answer(answers).await;
    assert!(sent.contains("session.sent"), "{sent}");
    until("the image is recorded", || {
        let written = std::fs::read_to_string(&log).unwrap_or_default();
        written.lines().any(|line| {
            let entry: serde_json::Value = serde_json::from_str(line).unwrap_or_default();
            entry["event"] == "session.image_unkept"
                && entry["session"] == "ses_1"
                && entry["reason"] == "IsADirectory"
                && entry["noted"] == "yes"
        })
    })
    .await;
}
