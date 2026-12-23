//! The limit on the indexes that hold carried items (ADR-0917). They are the only copy of those
//! items, so no index and no item goes: their full segments are packed, and only past the limit
//! is the output of the oldest tool calls that succeeded emptied. Every message, notice, item
//! position and image stays, and so do what each tool was asked, how it ended, the diff of an edit
//! and the output of a call that failed.
//!
//! A pass works in steps of one segment, so whoever runs it can yield between them. It packs from
//! the oldest segment up, so the next pass finds what is left by looking from the newest down to
//! the first packed one, and its cost follows what carries added since.

use std::collections::VecDeque;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use lervo_session_core::paging::ITEMS_PER_SEGMENT;
use lervo_session_protocol::codec::{decode_record, encode};
use lervo_session_store::packed::{self, Form};
use lervo_session_store::{ConversationStore, StoreError, retention, segment_ids};
use serde_json::Value;

use super::{NO_CACHE, carried};

/// What a pass did.
#[derive(Debug, Default)]
pub(crate) struct Outcome {
    /// Segments packed, and shortened.
    pub(crate) packed: u64,
    pub(crate) shortened: u64,
    /// Bytes both freed.
    pub(crate) freed: u64,
    /// The bytes of all carried indexes when they stay past the limit with nothing left that the
    /// pass could shorten.
    pub(crate) over: Option<u64>,
    /// The indexes with a part the pass left as it was, and why.
    pub(crate) failed: Vec<(String, StoreError)>,
}

/// One full segment of carried items.
#[derive(Debug)]
struct Place {
    directory: PathBuf,
    segment: u64,
}

/// The oldest segment of an index that is not shortened yet.
#[derive(Debug)]
struct Oldest {
    place: Place,
    created_at_ms: u64,
}

#[derive(Debug)]
enum Stage {
    Plan,
    Pack(VecDeque<Place>),
    Measure,
    Shorten { bytes: u64, oldest: Vec<Oldest> },
    Done,
}

/// One pass over the carried indexes under a root.
#[derive(Debug)]
pub(crate) struct Pass {
    root: PathBuf,
    limit: u64,
    stage: Stage,
    outcome: Outcome,
}

impl Pass {
    pub(crate) fn new(root: PathBuf, limit: u64) -> Self {
        Self {
            root,
            limit,
            stage: Stage::Plan,
            outcome: Outcome::default(),
        }
    }

    /// Does the next step and says whether another follows. No carry may run during a step; one
    /// may run between two. An index that meets a file error is left for the next pass, and a
    /// damaged segment is passed over; the pass goes on with the rest.
    pub(crate) fn step(&mut self) -> bool {
        self.stage = match std::mem::replace(&mut self.stage, Stage::Done) {
            Stage::Plan => Stage::Pack(self.unpacked()),
            Stage::Pack(mut places) => match places.pop_front() {
                Some(place) => {
                    if !self.pack(&place) {
                        places.retain(|other| other.directory != place.directory);
                    }
                    Stage::Pack(places)
                }
                None => Stage::Measure,
            },
            Stage::Measure => self.measure(),
            Stage::Shorten { bytes, oldest } => self.shorten(bytes, oldest),
            Stage::Done => Stage::Done,
        };
        !matches!(self.stage, Stage::Done)
    }

    pub(crate) fn outcome(self) -> Outcome {
        self.outcome
    }

    /// The carried indexes under the root. One whose marker cannot be read is left as it is.
    fn indexes(&mut self) -> Vec<PathBuf> {
        let mut indexes = Vec::new();
        match directories(&self.root) {
            Ok(directories) => {
                for directory in directories {
                    match carried(&directory) {
                        Ok(Some(_)) => indexes.push(directory),
                        Ok(None) => {}
                        Err(error) => self.failed(&directory, error.into()),
                    }
                }
            }
            Err(error) => {
                let root = self.root.clone();
                self.failed(&root, error.into());
            }
        }
        indexes
    }

    fn unpacked(&mut self) -> VecDeque<Place> {
        let mut places = VecDeque::new();
        for directory in self.indexes() {
            match unpacked(&directory) {
                Ok(segments) => places.extend(segments.into_iter().map(|segment| Place {
                    directory: directory.clone(),
                    segment,
                })),
                Err(error) => self.failed(&directory, error),
            }
        }
        places
    }

    /// Packs the segment at `place` and says whether the pass goes on with its index.
    fn pack(&mut self, place: &Place) -> bool {
        let packed = still_full(place).and_then(|full| {
            full.then(|| packed::pack(&place.directory, place.segment))
                .transpose()
        });
        match packed {
            Ok(Some(freed)) => {
                self.outcome.packed += 1;
                self.outcome.freed += freed;
                true
            }
            Ok(None) => true,
            Err(error) => {
                let goes_on = !leaves_index(&error);
                self.failed(&place.directory, error);
                goes_on
            }
        }
    }

    fn measure(&mut self) -> Stage {
        let (mut bytes, mut oldest) = (0, Vec::new());
        let indexes = self.indexes();
        for directory in &indexes {
            match retention::directory_bytes(directory) {
                Ok(held) => bytes += held.unwrap_or(0),
                Err(error) => self.failed(directory, error.into()),
            }
        }
        if bytes <= self.limit {
            return Stage::Done;
        }
        for directory in indexes {
            oldest.extend(self.oldest(Place {
                directory,
                segment: 0,
            }));
        }
        Stage::Shorten { bytes, oldest }
    }

    /// The first segment at `from` or after it that is not shortened yet.
    fn oldest(&mut self, from: Place) -> Option<Oldest> {
        match oldest(&from) {
            Ok(oldest) => oldest,
            Err(error) => {
                self.failed(&from.directory, error);
                None
            }
        }
    }

    /// Shortens the oldest segment of all while the indexes take more than the limit.
    fn shorten(&mut self, bytes: u64, mut oldest: Vec<Oldest>) -> Stage {
        if bytes <= self.limit {
            return Stage::Done;
        }
        let first = (0..oldest.len()).min_by_key(|&at| oldest.get(at).map(|o| o.created_at_ms));
        let Some(first) = first else {
            self.outcome.over = Some(bytes);
            return Stage::Done;
        };
        let place = oldest.swap_remove(first).place;
        let shortened = still_full(&place).and_then(|full| {
            full.then(|| packed::shorten(&place.directory, place.segment, without_output))
                .transpose()
        });
        let freed = match shortened {
            Ok(Some(freed)) => {
                self.outcome.shortened += 1;
                self.outcome.freed += freed;
                freed
            }
            Ok(None) => 0,
            Err(error) => {
                let leaves = leaves_index(&error);
                self.failed(&place.directory, error);
                if leaves {
                    return Stage::Shorten { bytes, oldest };
                }
                0
            }
        };
        oldest.extend(self.oldest(Place {
            segment: place.segment + 1,
            ..place
        }));
        Stage::Shorten {
            bytes: bytes.saturating_sub(freed),
            oldest,
        }
    }

    /// Keeps why a part of `directory` stayed as it was.
    fn failed(&mut self, directory: &Path, error: StoreError) {
        let name = directory.file_name().unwrap_or_default();
        self.outcome
            .failed
            .push((name.to_string_lossy().into_owned(), error));
    }
}

/// A file error would meet the later segments of the same index too. Another index may be free of
/// it: a folder that cannot be written says nothing of the one beside it.
fn leaves_index(error: &StoreError) -> bool {
    matches!(error, StoreError::Io(_))
}

fn directories(root: &Path) -> io::Result<Vec<PathBuf>> {
    let mut directories = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            directories.push(entry.path());
        }
    }
    directories.sort();
    Ok(directories)
}

/// How many leading segments of the index in `directory` hold only carried items. No start of the
/// session appends to them or cuts them. The last segment of an index never counts, even a full
/// one: an older session host repairs the last segment, and would cut a packed one to nothing.
fn full_segments(directory: &Path) -> Result<u64, StoreError> {
    let Some(carried) = carried(directory)? else {
        return Ok(0);
    };
    let before_last = segment_ids(directory)?.last().copied().unwrap_or(0);
    Ok(before_last.min(carried.count / ITEMS_PER_SEGMENT))
}

/// Whether `place` still is a full segment of carried items: a carry may have moved its index
/// since the pass found it. The carry's own pass then takes the index up.
fn still_full(place: &Place) -> Result<bool, StoreError> {
    Ok(place.segment < full_segments(&place.directory)?)
}

/// The full segments of the index in `directory` after its last packed one, oldest first.
fn unpacked(directory: &Path) -> Result<Vec<u64>, StoreError> {
    let mut plain = Vec::new();
    for segment in (0..full_segments(directory)?).rev() {
        if packed::form(directory, segment)? != Form::Plain {
            break;
        }
        plain.push(segment);
    }
    plain.reverse();
    Ok(plain)
}

fn oldest(from: &Place) -> Result<Option<Oldest>, StoreError> {
    for segment in from.segment..full_segments(&from.directory)? {
        if packed::form(&from.directory, segment)? != Form::Shortened {
            return Ok(Some(Oldest {
                created_at_ms: created_at_ms(&from.directory, segment)?,
                place: Place {
                    directory: from.directory.clone(),
                    segment,
                },
            }));
        }
    }
    Ok(None)
}

/// When the first item of `segment` was made. A damaged segment answers 0, so it is met, and
/// reported, first.
fn created_at_ms(directory: &Path, segment: u64) -> Result<u64, StoreError> {
    let first = segment * ITEMS_PER_SEGMENT;
    let Some(mut store) = ConversationStore::open_read_only(directory, NO_CACHE)? else {
        return Ok(0);
    };
    let read = match store.read(first, first + 1) {
        Ok(read) => read,
        Err(StoreError::Corrupt { .. }) => return Ok(0),
        Err(error) => return Err(error),
    };
    Ok(read
        .first()
        .and_then(|record| decode_record::<Value>(record).ok())
        .and_then(|item| item.get("createdAtMs")?.as_u64())
        .unwrap_or(0))
}

/// `record` with its tool output counted as omitted instead of kept, or `None` when it holds none
/// that may go. Only the output of a call that succeeded may: a diff, and what a failed call
/// said, can be the only account of what changed or went wrong.
fn without_output(record: &[u8]) -> Option<Vec<u8>> {
    let mut item = decode_record::<Value>(record).ok()?;
    if item.pointer("/tool/status")? != "succeeded" {
        return None;
    }
    let preview = item.pointer_mut("/tool/detail/preview")?.as_object_mut()?;
    if preview.get("format")? != "output" {
        return None;
    }
    let lines = preview.get("lines")?.as_array()?.len() as u64;
    if lines == 0 {
        return None;
    }
    let omitted = preview.get("omittedLines")?.as_u64()?;
    preview.insert("lines".to_owned(), Value::Array(Vec::new()));
    preview.insert("omittedLines".to_owned(), Value::from(omitted + lines));
    preview.insert("omittedAt".to_owned(), Value::from(0));
    encode(&item).ok()
}

#[cfg(test)]
mod tests;
