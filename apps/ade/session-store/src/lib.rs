//! The conversation index of one session (performance rules, "Conversations grow without bound").
//!
//! Items are stored as length-prefixed records in segment files of `ITEMS_PER_SEGMENT` items.
//! The index is a rebuildable projection of the provider's transcript, so appends skip `fsync`
//! and a torn final record is truncated when the index opens. Sealed segments are cached in a
//! byte-bounded cache; the open segment is read from the file. A full segment may be packed
//! (`packed`), which changes how its file is stored, never where an item is.

pub mod packed;
pub mod retention;

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};

use lervo_session_core::cache::ByteBoundedCache;
use lervo_session_core::paging::{ITEMS_PER_SEGMENT, locate};

use packed::Form;

/// The largest encoded item, matching the protocol's frame limit.
pub const MAX_RECORD_BYTES: usize = 1024 * 1024;

const HEADER_BYTES: usize = 4;
const SEGMENT_EXTENSION: &str = "seg";

/// Why the index could not be used. `Corrupt` means the caller rebuilds it from the transcript.
#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("conversation_index_io: {0}")]
    Io(#[from] io::Error),
    #[error("conversation_index_corrupt: segment {segment}")]
    Corrupt { segment: u64 },
    #[error("conversation_item_too_large: {bytes} bytes")]
    RecordTooLarge { bytes: usize },
    #[error("conversation_range_outside_index")]
    OutOfRange,
    #[error("conversation_index_read_only")]
    ReadOnly,
}

/// A segment read into memory: its bytes and the span of each record.
#[derive(Debug)]
struct Segment {
    bytes: Vec<u8>,
    spans: Vec<(usize, usize)>,
}

impl Segment {
    fn record(&self, slot: usize) -> Option<&[u8]> {
        let &(start, end) = self.spans.get(slot)?;
        self.bytes.get(start..end)
    }
}

/// The conversation index of one session.
#[derive(Debug)]
pub struct ConversationStore {
    directory: PathBuf,
    cache: ByteBoundedCache<u64, Segment>,
    total: u64,
    writer: Option<File>,
    /// Opened for reading only: appends fail, and nothing on disk changes.
    read_only: bool,
}

impl ConversationStore {
    /// Opens or creates the index in `directory`, keeping at most `cache_bytes` of sealed segments
    /// in memory.
    pub fn open(directory: impl Into<PathBuf>, cache_bytes: usize) -> Result<Self, StoreError> {
        let directory = directory.into();
        fs::create_dir_all(&directory)?;
        let total = stored_total(&directory, recover_tail)?;
        Ok(Self {
            directory,
            cache: ByteBoundedCache::new(cache_bytes),
            total,
            writer: None,
            read_only: false,
        })
    }

    /// Opens an index that exists, for reading only, such as a session's that does not run.
    /// Nothing is created or repaired: a torn final record, which the writer truncates when it
    /// opens the index, makes reading that segment fail. `None` when `directory` holds no index.
    pub fn open_read_only(
        directory: impl Into<PathBuf>,
        cache_bytes: usize,
    ) -> Result<Option<Self>, StoreError> {
        let directory = directory.into();
        if !directory.is_dir() {
            return Ok(None);
        }
        let total = stored_total(&directory, complete_records)?;
        Ok(Some(Self {
            directory,
            cache: ByteBoundedCache::new(cache_bytes),
            total,
            writer: None,
            read_only: true,
        }))
    }

    /// Items in the index.
    pub fn len(&self) -> u64 {
        self.total
    }

    /// Whether the index holds no items.
    pub fn is_empty(&self) -> bool {
        self.total == 0
    }

    /// Appends one encoded item and returns its position.
    pub fn append(&mut self, item: &[u8]) -> Result<u64, StoreError> {
        if self.read_only {
            return Err(StoreError::ReadOnly);
        }
        let mut record = Vec::with_capacity(HEADER_BYTES + item.len());
        push_record(&mut record, item)?;
        let position = self.total;
        let location = locate(position);
        if location.slot == 0 || self.writer.is_none() {
            self.writer = Some(
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(segment_path(&self.directory, location.segment))?,
            );
        }
        if let Some(writer) = self.writer.as_mut() {
            writer.write_all(&record)?;
        }
        self.total += 1;
        if location.slot + 1 == ITEMS_PER_SEGMENT {
            self.writer = None;
        }
        Ok(position)
    }

    /// Removes the items at `length` and after, so the next append is at `length`. The cut is
    /// found before anything changes; later segments then go first, highest first, so an
    /// interrupted truncation leaves a shorter index, never a gap. `Corrupt`, with nothing
    /// changed, when the segment that holds `length` lacks the items before it.
    pub fn truncate(&mut self, length: u64) -> Result<(), StoreError> {
        if self.read_only {
            return Err(StoreError::ReadOnly);
        }
        if length > self.total {
            return Err(StoreError::OutOfRange);
        }
        if length == self.total {
            return Ok(());
        }
        let location = locate(length);
        let path = segment_path(&self.directory, location.segment);
        let cut = match location.slot.checked_sub(1) {
            None => None,
            Some(last) => {
                let contents = packed::read(&path)?;
                let end = usize::try_from(last)
                    .ok()
                    .filter(|_| contents.undamaged)
                    .and_then(|last| spans(&contents.bytes).spans.get(last).copied())
                    .map(|(_, end)| end)
                    .ok_or(StoreError::Corrupt {
                        segment: location.segment,
                    })?;
                Some((contents.bytes, end))
            }
        };
        self.writer = None;
        for id in segment_ids(&self.directory)?.into_iter().rev() {
            if id < location.segment {
                break;
            }
            self.cache.remove(&id);
            if id > location.segment || cut.is_none() {
                fs::remove_file(segment_path(&self.directory, id))?;
            }
        }
        if let Some((mut bytes, end)) = cut {
            // The next append continues this segment, so a packed one becomes plain again.
            if packed::form_at(&path)? == Form::Plain {
                OpenOptions::new()
                    .write(true)
                    .open(&path)?
                    .set_len(end as u64)?;
            } else {
                bytes.truncate(end);
                packed::replace(&path, &bytes)?;
            }
        }
        self.total = length;
        Ok(())
    }

    /// The leading records of `segment` that read back whole, which `read` refuses for a damaged
    /// segment: what a cut into that segment can keep when `truncate` finds it damaged. A segment
    /// with no file has none.
    pub fn intact(&self, segment: u64) -> Result<Vec<Vec<u8>>, StoreError> {
        let bytes = match packed::read(&segment_path(&self.directory, segment)) {
            Ok(contents) => contents.bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error.into()),
        };
        Ok(spans(&bytes)
            .spans
            .into_iter()
            .filter_map(|(start, end)| bytes.get(start..end).map(<[u8]>::to_vec))
            .collect())
    }

    /// The encoded items at positions `[start, end)`.
    pub fn read(&mut self, start: u64, end: u64) -> Result<Vec<Vec<u8>>, StoreError> {
        if start > end || end > self.total {
            return Err(StoreError::OutOfRange);
        }
        let mut items = Vec::with_capacity(usize::try_from(end - start).unwrap_or(0));
        let mut position = start;
        while position < end {
            let location = locate(position);
            let segment_start = location.segment * ITEMS_PER_SEGMENT;
            let segment_end = (segment_start + ITEMS_PER_SEGMENT).min(end);
            items.extend(
                self.copy_records(location.segment, location.slot..segment_end - segment_start)?,
            );
            position = segment_end;
        }
        Ok(items)
    }

    fn copy_records(
        &mut self,
        segment: u64,
        slots: Range<u64>,
    ) -> Result<Vec<Vec<u8>>, StoreError> {
        let sealed = (segment + 1) * ITEMS_PER_SEGMENT <= self.total;
        if !sealed {
            let open = self.load(segment, self.total % ITEMS_PER_SEGMENT)?;
            return copy(&open, segment, slots);
        }
        if let Some(cached) = self.cache.get(&segment) {
            return copy(cached, segment, slots);
        }
        let loaded = self.load(segment, ITEMS_PER_SEGMENT)?;
        let copied = copy(&loaded, segment, slots)?;
        let size = loaded.bytes.len();
        self.cache.insert(segment, loaded, size);
        Ok(copied)
    }

    fn load(&self, segment: u64, expected: u64) -> Result<Segment, StoreError> {
        let packed::Contents { bytes, undamaged } =
            packed::read(&segment_path(&self.directory, segment))?;
        let spans = spans(&bytes);
        if !undamaged || spans.complete != bytes.len() || spans.spans.len() as u64 != expected {
            return Err(StoreError::Corrupt { segment });
        }
        Ok(Segment {
            bytes,
            spans: spans.spans,
        })
    }
}

fn copy(segment: &Segment, id: u64, slots: Range<u64>) -> Result<Vec<Vec<u8>>, StoreError> {
    slots
        .map(|slot| {
            usize::try_from(slot)
                .ok()
                .and_then(|slot| segment.record(slot))
                .map(<[u8]>::to_vec)
                .ok_or(StoreError::Corrupt { segment: id })
        })
        .collect()
}

/// Removes the whole index of a session.
pub fn remove(directory: &Path) -> Result<(), StoreError> {
    match fs::remove_dir_all(directory) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error.into()),
        _ => Ok(()),
    }
}

/// Adds `item` to `bytes` as one length-prefixed record.
fn push_record(bytes: &mut Vec<u8>, item: &[u8]) -> Result<(), StoreError> {
    let length = u32::try_from(item.len())
        .ok()
        .filter(|_| item.len() <= MAX_RECORD_BYTES)
        .ok_or(StoreError::RecordTooLarge { bytes: item.len() })?;
    bytes.extend_from_slice(&length.to_be_bytes());
    bytes.extend_from_slice(item);
    Ok(())
}

struct Spans {
    spans: Vec<(usize, usize)>,
    complete: usize,
}

/// The records in `bytes`, and how many leading bytes hold complete records.
fn spans(bytes: &[u8]) -> Spans {
    let mut spans = Vec::new();
    let mut offset = 0;
    while let Some(header) = bytes
        .get(offset..)
        .and_then(|rest| rest.first_chunk::<HEADER_BYTES>())
    {
        let length = u32::from_be_bytes(*header) as usize;
        let start = offset + HEADER_BYTES;
        let end = start + length;
        if length > MAX_RECORD_BYTES || end > bytes.len() {
            break;
        }
        spans.push((start, end));
        offset = end;
    }
    Spans {
        spans,
        complete: offset,
    }
}

/// The items in the index in `directory`, counting the open segment's records with `records`.
fn stored_total(
    directory: &Path,
    records: fn(&Path) -> Result<u64, StoreError>,
) -> Result<u64, StoreError> {
    let segments = segment_ids(directory)?;
    let Some(&last) = segments.last() else {
        return Ok(0);
    };
    if segments.iter().copied().ne(0..=last) {
        return Err(StoreError::Corrupt { segment: last });
    }
    let path = segment_path(directory, last);
    // Only a full segment is packed, so a packed one has no tail to count or repair.
    let held = match packed::form_at(&path)? {
        Form::Plain => records(&path)?,
        Form::Packed | Form::Shortened => ITEMS_PER_SEGMENT,
    };
    Ok(last * ITEMS_PER_SEGMENT + held)
}

/// The complete records the open segment holds, leaving a torn final record in place.
fn complete_records(path: &Path) -> Result<u64, StoreError> {
    Ok(spans(&fs::read(path)?).spans.len() as u64)
}

/// Truncates a torn final record and returns the records the open segment holds.
fn recover_tail(path: &Path) -> Result<u64, StoreError> {
    let bytes = fs::read(path)?;
    let spans = spans(&bytes);
    if spans.complete != bytes.len() {
        OpenOptions::new()
            .write(true)
            .open(path)?
            .set_len(spans.complete as u64)?;
    }
    Ok(spans.spans.len() as u64)
}

fn segment_path(directory: &Path, segment: u64) -> PathBuf {
    directory.join(format!("{segment:016x}.{SEGMENT_EXTENSION}"))
}

/// The segments of the index in `directory`, in order.
pub fn segment_ids(directory: &Path) -> Result<Vec<u64>, StoreError> {
    let mut ids = Vec::new();
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        if path
            .extension()
            .is_some_and(|extension| extension == SEGMENT_EXTENSION)
            && let Some(id) = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .and_then(|stem| u64::from_str_radix(stem, 16).ok())
        {
            ids.push(id);
        }
    }
    ids.sort_unstable();
    Ok(ids)
}
