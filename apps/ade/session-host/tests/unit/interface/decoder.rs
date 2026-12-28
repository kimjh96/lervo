use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::{
    Decoded, Failure, FailureCode, OwnerMessage, SentImage, StreamDecoder,
};
use lervo_session_core::transcript::{Content, Input};
use serde_json::{Value, json};
use tokio::time::Instant;

use super::{HELD_FOR, HELD_SEND, ScriptDecoder};
use crate::images::NOT_BASE64;

/// The first bytes of a PNG of 640 by 400: its signature, and its header's length, name and sides.
const PNG: [u8; 24] = [
    0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', 0, 0, 0, 13, b'I', b'H', b'D', b'R', 0, 0,
    0x02, 0x80, 0, 0, 0x01, 0x90,
];
/// `shasum -a 256` of those bytes.
const PNG_IDENTITY: &str = "8a0734b1f8ec317120fea37c6a67741632696dba8484d911b696de62ea5b2c0d";
/// `shasum -a 256` of the three bytes `jpg`.
const JPEG_IDENTITY: &str = "f8146b6cb4961f87a1519047b8c83402754ed108ade55457d43166e564b7b4fe";

fn message() -> OwnerMessage {
    OwnerMessage {
        id: "msg_interface".to_owned(),
        pressed_at_ms: 0,
    }
}

fn image(media_type: &str, bytes: &[u8]) -> SentImage {
    SentImage {
        media_type: media_type.to_owned(),
        data: STANDARD.encode(bytes),
    }
}

/// The marks of the message that a reply with `images` shows.
async fn marked(images: &[SentImage]) -> Option<String> {
    let sent = ScriptDecoder::default()
        .send_message("Look", images, &message())
        .await;
    let (_, decoded) = sent.expect("a reply");
    decoded
        .into_iter()
        .find_map(|shown| match shown {
            Decoded::Conversation(Input::Item {
                content: Content::UserMessage { images, .. },
                ..
            }) => Some(images),
            _ => None,
        })
        .expect("the message")
}

#[tokio::test]
async fn a_message_marks_its_images_by_format_identity_and_a_pngs_size() {
    let images = [image("image/png", &PNG), image("image/jpeg", b"jpg")];
    let marks = marked(&images).await.expect("marks");
    assert_eq!(
        serde_json::from_str::<Value>(&marks).expect("JSON"),
        json!([
            {
                "mediaType": "image/png",
                "imageId": PNG_IDENTITY,
                "width": 640,
                "height": 400,
            },
            { "mediaType": "image/jpeg", "imageId": JPEG_IDENTITY },
        ])
    );
    assert_eq!(marked(&[]).await, None);
}

#[tokio::test]
async fn an_image_that_is_not_base64_fails_the_reply_and_starts_no_turn() {
    let unreadable = SentImage {
        media_type: "image/png".to_owned(),
        data: "not Base64!".to_owned(),
    };
    let mut decoder = ScriptDecoder::default();
    let sent = decoder
        .send_message("Look", &[image("image/png", &PNG), unreadable], &message())
        .await;
    let failure = Failure::new(FailureCode::ImagesUnsupported).because(NOT_BASE64);
    assert_eq!(sent.map(|(line, _)| line), Err(failure));
    assert!(!decoder.in_turn);
}

#[tokio::test(start_paused = true)]
async fn only_a_reply_that_starts_with_the_held_words_waits_before_it_is_sent() {
    for (text, waits) in [(format!("{HELD_SEND}."), true), ("Look".to_owned(), false)] {
        let asked = Instant::now();
        let sent = ScriptDecoder::default()
            .send_message(&text, &[], &message())
            .await;
        let (line, _) = sent.expect("a reply");
        assert_eq!(line, format!("{text}\n").into_bytes());
        assert_eq!(asked.elapsed() >= HELD_FOR, waits, "{text}");
    }
}
