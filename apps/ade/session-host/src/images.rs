//! The images a session's messages carried, kept beside its conversation index under their
//! identity, the SHA-256 of their bytes (sessions specification, "Images in a message"). The
//! index keeps only each image's mark; `image.read` returns the bytes. A rebuild of the index keeps
//! them, and the cap on all indexes counts them. An image that could not be kept leaves a note of why
//! under the same identity, so `image.read` tells it from one this session host was never given.

use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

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

/// The extension of the note an image that is not kept leaves: it holds the reason alone. With the
/// prefix, a rebuild of the index keeps it and a join of indexes carries it on.
const NOTE: &str = "unkept";

/// Why an image is not kept, besides the kind of a file error.
const UNKNOWN_FORMAT: &str = "unknown_format";
const NOT_BASE64: &str = "not_base64";

/// The reason of a note that holds none, as when the system ended while it was written.
const UNKNOWN_REASON: &str = "unknown";
/// The longest reason a note is read for; the names of file errors are far shorter.
const MAX_REASON_BYTES: usize = 64;

/// An image that is not kept; its message still goes.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Unkept {
    /// Why, as a code.
    pub(crate) reason: String,
    /// Whether the note of it was written. Without one, as on a disk with no room at all, only this
    /// session host remembers it (`Unnoted`).
    pub(crate) noted: bool,
}

/// Images remembered at most without a note; the oldest leaves first.
const MAX_UNNOTED: usize = 1_024;

/// Why images are not kept whose note could not be written either, by the note's path. It lasts as
/// long as this session host and the directory's place, or until a read finds room for the note.
#[derive(Default)]
pub(crate) struct Unnoted(Mutex<VecDeque<(PathBuf, String)>>);

impl Unnoted {
    fn entries(&self) -> MutexGuard<'_, VecDeque<(PathBuf, String)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn remember(&self, note: PathBuf, reason: String) {
        let mut entries = self.entries();
        entries.retain(|(path, _)| *path != note);
        if entries.len() == MAX_UNNOTED {
            entries.pop_front();
        }
        entries.push_back((note, reason));
    }

    fn forget(&self, note: &Path) {
        self.entries().retain(|(path, _)| path != note);
    }

    /// The reason remembered for `note`, which is written now if there is room for it again.
    fn reason(&self, note: &Path) -> Option<String> {
        let reason = self
            .entries()
            .iter()
            .find(|(path, _)| path == note)
            .map(|(_, reason)| reason.clone())?;
        if fs::write(note, &reason).is_ok() {
            self.forget(note);
        }
        Some(reason)
    }
}

/// What a directory holds of an image.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Held {
    /// The image, as its media type and Base64 bytes.
    Kept(&'static str, String),
    /// The image was given and could not be kept, for this reason.
    Unkept(String),
    /// Nothing says the image was ever given.
    Unknown,
}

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
/// image already kept is left as it is, and one cut short earlier is replaced. Each image that is
/// not kept leaves a note of why, or is remembered in `unnoted` when no note can be written; both go
/// once the image is kept after all.
#[must_use]
pub(crate) fn keep(directory: &Path, images: &[SentImage], unnoted: &Unnoted) -> Vec<Unkept> {
    images
        .iter()
        .filter_map(|image| keep_one(directory, image, unnoted).err())
        .collect()
}

fn keep_one(directory: &Path, image: &SentImage, unnoted: &Unnoted) -> Result<(), Unkept> {
    let Ok(bytes) = STANDARD.decode(image.data.as_bytes()) else {
        // Without bytes there is no identity to ask for it by, so there is nothing to note.
        return Err(Unkept {
            reason: NOT_BASE64.to_owned(),
            noted: false,
        });
    };
    let id = identity(&bytes);
    let note = path(directory, &id, NOTE);
    match write(directory, &id, &image.media_type, &bytes) {
        Ok(()) => {
            // A note that stays does no harm: `read` looks for the image first.
            let _ = fs::remove_file(&note);
            unnoted.forget(&note);
            Ok(())
        }
        Err(reason) => {
            let noted = fs::write(&note, &reason).is_ok();
            if noted {
                unnoted.forget(&note);
            } else {
                // Part of a note would hide the reason.
                let _ = fs::remove_file(&note);
                unnoted.remember(note, reason.clone());
            }
            Err(Unkept { reason, noted })
        }
    }
}

/// Writes an image's file, or answers why it could not.
fn write(directory: &Path, id: &str, media_type: &str, bytes: &[u8]) -> Result<(), String> {
    let extension = extension(media_type).ok_or(UNKNOWN_FORMAT)?;
    let target = path(directory, id, extension);
    if holds(&target, bytes) {
        return Ok(());
    }
    let staged = directory.join(STAGED);
    fs::write(&staged, bytes)
        .and_then(|()| fs::rename(&staged, &target))
        .map_err(|error| {
            // What was written of it gives its room back, which the note may need.
            let _ = fs::remove_file(&staged);
            format!("{:?}", error.kind())
        })
}

/// What `directory` holds of the image `id`, or `unnoted` remembers of it. `id` is the protocol's 64
/// hex digits, so it never leaves the directory.
pub(crate) fn read(directory: &Path, id: &str, unnoted: &Unnoted) -> Held {
    if id.len() != 64 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Held::Unknown;
    }
    kept(directory, id)
        .or_else(|| unkept(directory, id, unnoted))
        // An image kept between the two looks took its note away with it.
        .or_else(|| kept(directory, id))
        .unwrap_or(Held::Unknown)
}

/// The image `id`, when `directory` keeps it.
fn kept(directory: &Path, id: &str) -> Option<Held> {
    FORMATS.iter().find_map(|(media, extension)| {
        fs::read(path(directory, id, extension))
            .ok()
            .map(|bytes| Held::Kept(media, STANDARD.encode(bytes)))
    })
}

/// Why the image `id` is not kept, when its note or `unnoted` says so.
fn unkept(directory: &Path, id: &str, unnoted: &Unnoted) -> Option<Held> {
    let note = path(directory, id, NOTE);
    fs::read_to_string(&note)
        .ok()
        .map(|noted| reason_in(&noted))
        .or_else(|| unnoted.reason(&note))
        .map(Held::Unkept)
}

/// The reason a note holds, as a code.
fn reason_in(note: &str) -> String {
    let code = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_';
    if note.is_empty() || note.len() > MAX_REASON_BYTES || !note.bytes().all(code) {
        return UNKNOWN_REASON.to_owned();
    }
    note.to_owned()
}

#[cfg(test)]
#[path = "../tests/unit/images.rs"]
mod tests;
