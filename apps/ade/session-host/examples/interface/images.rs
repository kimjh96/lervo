//! What a scripted conversation keeps of the images of a message: the marks the Lervo core writes
//! (`packages/adapter-contract/src/hosted-images.ts`), so the interface reads each image back.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::{Failure, FailureCode, SentImage};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// Where a PNG's header holds its width and its height, four bytes each.
const PNG_WIDTH: usize = 16;
const PNG_HEIGHT: usize = 20;

/// Why an image has no mark: its data is not Base64, in the session host's word for it
/// (`session-host/src/images.rs`).
pub const NOT_BASE64: &str = "not_base64";

/// The marks of `images` as the conversation stores them, or none for a message without images. An
/// image that cannot be read fails the message, so no mark names bytes that nobody sent.
pub fn marks(images: &[SentImage]) -> Result<Option<String>, Failure> {
    let marks = images.iter().map(mark).collect::<Result<Vec<_>, _>>()?;
    Ok((!marks.is_empty()).then(|| Value::from(marks).to_string()))
}

/// An image's format, its identity, and a PNG's size, the format a pasted picture is sent in here.
fn mark(image: &SentImage) -> Result<Value, Failure> {
    let bytes = STANDARD
        .decode(&image.data)
        .map_err(|_| Failure::new(FailureCode::ImagesUnsupported).because(NOT_BASE64))?;
    let identity: String = Sha256::digest(&bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let mut mark = json!({ "mediaType": image.media_type, "imageId": identity });
    let side = |at: usize| {
        let bytes = bytes.get(at..at + size_of::<u32>())?;
        Some(u32::from_be_bytes(bytes.try_into().ok()?))
    };
    if image.media_type == "image/png"
        && let (Some(width), Some(height)) = (side(PNG_WIDTH), side(PNG_HEIGHT))
    {
        mark["width"] = json!(width);
        mark["height"] = json!(height);
    }
    Ok(mark)
}
