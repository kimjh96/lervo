//! The images a session's messages carried, kept beside its conversation index under their
//! identity, the SHA-256 of their bytes (sessions specification, "Images in a message"). The
//! index keeps only each image's mark; `image.read` returns the bytes. A rebuild of the index keeps
//! them, and the cap on all indexes counts them.

use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::SentImage;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

/// The prefix of an image file, which a rebuild of the index keeps.
pub(crate) const PREFIX: &str = "img-";

/// The name an image has while it is written. An end meanwhile leaves this one file, which the next
/// image overwrites; without the prefix, no join of indexes carries it on.
const STAGED: &str = "image.staged";

/// Why an image is not kept, besides the kind of a file error.
const UNKNOWN_FORMAT: &str = "unknown_format";
const NOT_BASE64: &str = "not_base64";

const FORMATS: [(&str, &str); 4] = [
    ("image/png", "png"),
    ("image/jpeg", "jpg"),
    ("image/gif", "gif"),
    ("image/webp", "webp"),
];

fn extension(media_type: &str) -> Option<&'static str> {
    FORMATS
        .iter()
        .find(|(media, _)| *media == media_type)
        .map(|(_, extension)| *extension)
}

/// Images one message carries at most, and Base64 characters one image holds at most, as the
/// protocol bounds `session.send`'s images.
const MAX_IMAGES: usize = 3;
const MAX_IMAGE_CHARACTERS: usize = 240_000;

/// Takes the images pasted with the instruction of `workspace.start` or `room.join` out of its
/// arguments, so the core receives the text alone and the session host sends the images with the
/// message. Images outside the protocol's bounds are dropped.
pub(crate) fn take(arguments: &mut Map<String, Value>) -> Vec<SentImage> {
    let Some(Value::Array(images)) = arguments.remove("images") else {
        return Vec::new();
    };
    images
        .iter()
        .filter_map(|image| {
            let media_type = image.get("mediaType")?.as_str()?;
            let data = image.get("data")?.as_str()?;
            (extension(media_type).is_some()
                && !data.is_empty()
                && data.len() <= MAX_IMAGE_CHARACTERS)
                .then(|| SentImage {
                    media_type: media_type.to_owned(),
                    data: data.to_owned(),
                })
        })
        .take(MAX_IMAGES)
        .collect()
}

/// The identity of an image: the SHA-256 of its bytes, in lowercase hex.
fn identity(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn path(directory: &Path, id: &str, extension: &str) -> PathBuf {
    directory.join(format!("{PREFIX}{id}.{extension}"))
}

/// Whether the file at `target` is `bytes`, whole.
fn holds(target: &Path, bytes: &[u8]) -> bool {
    fs::read(target).is_ok_and(|kept| kept == bytes)
}

/// Whether the image file at `path` is whole: its bytes have the identity its name says.
pub(crate) fn whole(path: &Path) -> bool {
    let named = path.file_stem().and_then(|stem| stem.to_str());
    let Some(id) = named.and_then(|stem| stem.strip_prefix(PREFIX)) else {
        return false;
    };
    fs::read(path).is_ok_and(|bytes| identity(&bytes) == id)
}

/// Keeps each image in `directory` under its identity, which it gets once it is written whole. An
/// image already kept is left as it is, and one cut short earlier is replaced. Answers why each
/// image that is not kept is not, as a code for the diagnostics log; its message still goes.
#[must_use]
pub(crate) fn keep(directory: &Path, images: &[SentImage]) -> Vec<String> {
    images
        .iter()
        .filter_map(|image| keep_one(directory, image).err())
        .collect()
}

fn keep_one(directory: &Path, image: &SentImage) -> Result<(), String> {
    let extension = extension(&image.media_type).ok_or(UNKNOWN_FORMAT)?;
    let decoded = STANDARD.decode(image.data.as_bytes());
    let bytes = decoded.map_err(|_| NOT_BASE64)?;
    let target = path(directory, &identity(&bytes), extension);
    if holds(&target, &bytes) {
        return Ok(());
    }
    let staged = directory.join(STAGED);
    fs::write(&staged, &bytes)
        .and_then(|()| fs::rename(&staged, &target))
        .map_err(|error| format!("{:?}", error.kind()))
}

/// The media type and Base64 bytes of the image `id` kept in `directory`, if any. `id` is the
/// protocol's 64 hex digits, so it never leaves the directory.
pub(crate) fn read(directory: &Path, id: &str) -> Option<(&'static str, String)> {
    if id.len() != 64 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    FORMATS.iter().find_map(|(media, extension)| {
        fs::read(path(directory, id, extension))
            .ok()
            .map(|bytes| (*media, STANDARD.encode(bytes)))
    })
}

#[cfg(test)]
#[path = "../tests/unit/images.rs"]
mod tests;
