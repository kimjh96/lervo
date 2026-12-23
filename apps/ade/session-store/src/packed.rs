//! Packed segments: a full segment rewritten to take less disk (ADR-0916). A packed segment
//! holds the same number of records at the same slots, behind a four-byte head that no plain
//! segment starts with: it reads as a record longer than `MAX_RECORD_BYTES`, so a reader that
//! does not know the form finds a damaged segment, never wrong items. A rewrite is written whole
//! and synced beside the segment before it takes its name, so a stop leaves one or the other.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::Path;

use flate2::Compression;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use lervo_session_core::paging::ITEMS_PER_SEGMENT;

use crate::{HEADER_BYTES, MAX_RECORD_BYTES, StoreError, push_record, segment_path, spans};

const HEAD_BYTES: usize = 4;
const PACKED: [u8; HEAD_BYTES] = *b"LSGp";
const SHORTENED: [u8; HEAD_BYTES] = *b"LSGs";

/// The most bytes the records of a segment take: more from a packed one is damage.
const MAX_SEGMENT_BYTES: usize = ITEMS_PER_SEGMENT as usize * (HEADER_BYTES + MAX_RECORD_BYTES);

/// The most bytes of a damaged segment lost before its damage.
const READ_BYTES: usize = 4096;

/// The extension of a rewritten segment before it takes the segment's name.
const STAGED_EXTENSION: &str = "seg-staged";

/// How a segment is stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Form {
    /// Records as they were appended.
    Plain,
    /// The same records, compressed.
    Packed,
    /// Compressed, after its caller shortened records in it.
    Shortened,
}

/// The records' bytes of a segment file, whatever its form.
pub(crate) struct Contents {
    pub(crate) bytes: Vec<u8>,
    /// Whether a packed segment read back undamaged. When not, `bytes` is what came before the
    /// damage was found. Always true of a plain one, whose records alone tell.
    pub(crate) undamaged: bool,
}

/// The form of `segment` in `directory`.
pub fn form(directory: &Path, segment: u64) -> io::Result<Form> {
    form_at(&segment_path(directory, segment))
}

pub(crate) fn form_at(path: &Path) -> io::Result<Form> {
    let mut head = Vec::with_capacity(HEAD_BYTES);
    File::open(path)?
        .take(HEAD_BYTES as u64)
        .read_to_end(&mut head)?;
    Ok(form_of(&head))
}

fn form_of(bytes: &[u8]) -> Form {
    match bytes.first_chunk::<HEAD_BYTES>() {
        Some(&PACKED) => Form::Packed,
        Some(&SHORTENED) => Form::Shortened,
        _ => Form::Plain,
    }
}

pub(crate) fn read(path: &Path) -> io::Result<Contents> {
    let bytes = fs::read(path)?;
    Ok(match form_of(&bytes) {
        Form::Plain => Contents {
            bytes,
            undamaged: true,
        },
        Form::Packed | Form::Shortened => unpacked(&bytes),
    })
}

fn unpacked(file: &[u8]) -> Contents {
    let mut decoder = ZlibDecoder::new(file.get(HEAD_BYTES..).unwrap_or_default());
    let mut bytes = Vec::new();
    // A read that meets damage gives nothing of what it read, so each read is small.
    let mut chunk = [0; READ_BYTES];
    let undamaged = loop {
        match decoder.read(&mut chunk) {
            Ok(0) => break true,
            Ok(_) if bytes.len() > MAX_SEGMENT_BYTES => break false,
            Ok(read) => bytes.extend_from_slice(chunk.get(..read).unwrap_or_default()),
            Err(_) => break false,
        }
    };
    Contents { bytes, undamaged }
}

/// Compresses the full `segment`, changing no record, and returns the bytes it freed. The caller
/// makes sure nothing appends to, cuts or moves the segment meanwhile. `Corrupt`, with nothing
/// changed, when the segment does not hold every record whole.
pub fn pack(directory: &Path, segment: u64) -> Result<u64, StoreError> {
    rewrite(directory, segment, PACKED, |_| None)
}

/// As `pack`, with each record `shortened` answers for replaced by its answer.
pub fn shorten(
    directory: &Path,
    segment: u64,
    shortened: impl Fn(&[u8]) -> Option<Vec<u8>>,
) -> Result<u64, StoreError> {
    rewrite(directory, segment, SHORTENED, shortened)
}

fn rewrite(
    directory: &Path,
    segment: u64,
    head: [u8; HEAD_BYTES],
    change: impl Fn(&[u8]) -> Option<Vec<u8>>,
) -> Result<u64, StoreError> {
    let path = segment_path(directory, segment);
    let before = fs::metadata(&path)?.len();
    let contents = read(&path)?;
    let found = spans(&contents.bytes);
    if !contents.undamaged
        || found.complete != contents.bytes.len()
        || found.spans.len() as u64 != ITEMS_PER_SEGMENT
    {
        return Err(StoreError::Corrupt { segment });
    }
    let mut records = Vec::with_capacity(contents.bytes.len());
    for (start, end) in found.spans {
        let record = contents
            .bytes
            .get(start..end)
            .ok_or(StoreError::Corrupt { segment })?;
        let changed = change(record);
        push_record(&mut records, changed.as_deref().unwrap_or(record))?;
    }
    let mut encoder = ZlibEncoder::new(head.to_vec(), Compression::default());
    encoder.write_all(&records)?;
    let file = encoder.finish()?;
    // The segment may be the only copy of its items, so what replaces it must read back first.
    let back = unpacked(&file);
    if !back.undamaged || back.bytes != records {
        return Err(StoreError::Corrupt { segment });
    }
    replace(&path, &file)?;
    Ok(before.saturating_sub(file.len() as u64))
}

/// Puts `bytes` in the place of the segment file at `path`, whole.
pub(crate) fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let staged = path.with_extension(STAGED_EXTENSION);
    let mut file = File::create(&staged)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    fs::rename(staged, path)
}
