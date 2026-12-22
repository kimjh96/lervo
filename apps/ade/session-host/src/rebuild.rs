//! Rebuilding a native conversation's index from the provider's own transcript, the canonical
//! conversation (invariant 4): turns from the CLI conversation, which leaves no items in the
//! index, appear in the native conversation, and a damaged index heals. Lervo's own lines, such as
//! the work a turn's mentions carried, are not in the transcript; they stay at their times.

use std::collections::{BTreeSet, VecDeque};
use std::io;
use std::path::Path;

use lervo_session_core::paging::{ITEMS_PER_SEGMENT, item_id};
use lervo_session_core::ports::TranscriptMark;
use lervo_session_core::transcript::{Change, Content, Input, Item, Transcript};
use lervo_session_protocol::codec::{decode_record, encode};
use lervo_session_protocol::{ConversationItem, Identifier, LervoNoticeItem};
use lervo_session_store::{ConversationStore, StoreError};

use crate::carried::{self, Carried};
use crate::items::to_wire;
use crate::transcript_mark::{self, Resume};
use crate::transcript_read::Read;

/// Why an index's mark is dropped: the index no longer holds the items the mark counts.
const INDEX_MOVED: &str = "index_moved";
/// Why an index's mark is dropped: a segment the mark counts is damaged, and only a whole read
/// rebuilds it.
pub(crate) const INDEX_DAMAGED: &str = "index_damaged";

/// The items `transcript` places, as the live transcript would: long text splits the same way.
fn projected(transcript: Vec<Input>) -> Vec<Item> {
    let mut projection = Transcript::new(0);
    let mut items = Vec::new();
    for input in transcript {
        for change in projection.apply(input) {
            if let Change::Appended(item) | Change::Completed(item) = change
                && !item.streaming
            {
                items.push(item);
            }
        }
    }
    items
}

/// What the index holds after a point besides the transcript's items.
struct Kept {
    /// Its Lervo lines, in their order, from the segments that could be read.
    lines: Vec<LervoNoticeItem>,
    /// The positions of the items it holds of the transcript, in their order.
    positions: Vec<u64>,
    /// A sealed segment is damaged: the index is rebuilt whatever it holds, and the lines of that
    /// segment are lost with it.
    damaged: bool,
}

/// The Lervo notices of `store` from `from` whose codes no transcript item has, in their order:
/// lines the session host, the core, and the live stream added, such as `work_mentions` and
/// `provider_turn_failed`, which the transcript never holds. A notice whose code the transcript
/// does have, such as `turn_ended`, comes from the transcript.
fn kept(store: &mut ConversationStore, items: &[Item], from: u64) -> Result<Kept, StoreError> {
    let transcript_codes: BTreeSet<&str> = items
        .iter()
        .filter_map(|item| match &item.content {
            Content::LervoNotice { code, .. } => Some(code.as_str()),
            _ => None,
        })
        .collect();
    let mut lines = Vec::new();
    let mut positions = Vec::new();
    let mut damaged = false;
    let mut start = from;
    while start < store.len() {
        // Read one segment at a time, so a damaged one loses only its own lines.
        let end = store
            .len()
            .min((start / ITEMS_PER_SEGMENT + 1) * ITEMS_PER_SEGMENT);
        let records = match store.read(start, end) {
            Ok(records) => records,
            Err(StoreError::Corrupt { .. }) => {
                damaged = true;
                start = end;
                continue;
            }
            Err(error) => return Err(error),
        };
        for (position, record) in (start..).zip(records) {
            match decode_record(&record) {
                Ok(ConversationItem::LervoNoticeItem(notice))
                    if !transcript_codes.contains(notice.code.as_str()) =>
                {
                    lines.push(notice);
                }
                _ => positions.push(position),
            }
        }
        start = end;
    }
    Ok(Kept {
        lines,
        positions,
        damaged,
    })
}

/// An index opened with the transcript read it was given.
pub(crate) struct Opened {
    pub(crate) store: ConversationStore,
    /// Why the read after the index's mark could not apply: the mark is dropped and the index
    /// stays as it is, so the next open reads the transcript whole.
    pub(crate) mark_dropped: Option<&'static str>,
}

/// Opens the index in `directory` and brings it to the transcript `read`.
///
/// A whole read covers the index after the items it carried. When its items differ in number from
/// the items the index holds there besides its Lervo lines, or a sealed segment there is damaged,
/// it replaces those items with the transcript's and the Lervo lines it could read, each line
/// before the first item made after it. The carried items, which came from the sessions this one
/// continues (ADR-0821) and are in no transcript of its own, stay. An empty whole read, such as
/// of a transcript the provider did not keep, never replaces anything.
///
/// A read after the index's mark covers the index after the items its mark keeps, the same way,
/// so an open costs what the transcript gained since (ADR-0824). The read's own mark is kept with
/// the index's items before it for the next open, or dropped when the read gave none. Damage
/// before the mark is not read here; a range read finds it and drops the mark (`index_damage`).
pub(crate) fn open_synced(
    directory: &Path,
    cache_bytes: usize,
    read: Option<Read>,
) -> Result<Opened, StoreError> {
    let mut store = ConversationStore::open(directory, cache_bytes)?;
    let Some(Read { items, from, mark }) = read else {
        return Ok(Opened::as_is(store));
    };
    let items = projected(items);
    let recorded = carried::carried(directory)?;
    let carried = recorded
        .as_ref()
        .map_or(0, |recorded| recorded.count.min(store.len()));
    let mut prefix = from.unwrap_or(carried);
    if prefix < carried || prefix > store.len() {
        // The index no longer holds what lay before the mark.
        return dropped(directory, store, INDEX_MOVED);
    }
    if items.is_empty() {
        // Only a read after the mark is anchored with nothing in it.
        keep_mark(directory, from.and(mark), prefix, &[])?;
        return Ok(Opened::as_is(store));
    }
    let Kept {
        lines,
        positions,
        damaged,
    } = kept(&mut store, &items, prefix)?;
    if !damaged && positions.len() == items.len() {
        keep_mark(directory, mark, prefix, &positions)?;
        return Ok(Opened::as_is(store));
    }
    if from.is_some() {
        match store.truncate(prefix) {
            Ok(()) => {}
            // What lies before the mark is damaged too, and only a whole read rebuilds it.
            Err(StoreError::Corrupt { .. }) => return dropped(directory, store, INDEX_DAMAGED),
            Err(error) => return Err(error),
        }
    } else {
        prefix = keep_carried(&mut store, carried)?;
        if let Some(recorded) = recorded.filter(|recorded| recorded.count != prefix) {
            carried::mark(
                directory,
                &Carried {
                    count: prefix,
                    ..recorded
                },
            )?;
        }
    }
    let positions = append_between(&mut store, items, lines)?;
    keep_mark(directory, mark, prefix, &positions)?;
    Ok(Opened::as_is(store))
}

impl Opened {
    fn as_is(store: ConversationStore) -> Self {
        Self {
            store,
            mark_dropped: None,
        }
    }
}

fn dropped(
    directory: &Path,
    store: ConversationStore,
    reason: &'static str,
) -> Result<Opened, StoreError> {
    transcript_mark::remove(directory)?;
    Ok(Opened {
        store,
        mark_dropped: Some(reason),
    })
}

/// Appends `items` at the index's end, with `lines` each before the first item made after it,
/// and returns the items' positions. An item that cannot be encoded ends it; the items before it
/// stay.
fn append_between(
    store: &mut ConversationStore,
    items: Vec<Item>,
    lines: Vec<LervoNoticeItem>,
) -> Result<Vec<u64>, StoreError> {
    let mut lines = VecDeque::from(lines);
    let mut positions = Vec::with_capacity(items.len());
    for mut item in items {
        while lines
            .front()
            .is_some_and(|line| line.created_at_ms.0 < item.created_at_ms)
        {
            let Some(line) = lines.pop_front() else { break };
            append_line(store, line)?;
        }
        item.position = store.len();
        let Some(record) = to_wire(&item).and_then(|wire| encode(&wire).ok()) else {
            return Ok(positions);
        };
        store.append(&record)?;
        positions.push(item.position);
    }
    for line in lines {
        append_line(store, line)?;
    }
    Ok(positions)
}

/// Keeps `mark` for the index's next open, with the items before it: those up to the `settled`th
/// of the read's items at `positions`, or up to `prefix` when none of them is. Without a mark, or
/// with one past the items the index took, the next open reads whole.
fn keep_mark(
    directory: &Path,
    mark: Option<TranscriptMark>,
    prefix: u64,
    positions: &[u64],
) -> io::Result<()> {
    let kept = mark.as_ref().and_then(|mark| match mark.settled {
        0 => Some(prefix),
        settled => usize::try_from(settled - 1)
            .ok()
            .and_then(|last| positions.get(last))
            .map(|position| position + 1),
    });
    match (mark, kept) {
        (Some(mark), Some(kept)) => transcript_mark::write(
            directory,
            &Resume {
                after: mark.after,
                kept,
            },
        ),
        _ => transcript_mark::remove(directory).map(drop),
    }
}

/// Cuts `store` back to its `carried` items and returns how many it keeps. When the segment that
/// holds the cut is damaged, the carried items end after the last one of it that reads back whole:
/// the items after it cannot be read back from any transcript.
fn keep_carried(store: &mut ConversationStore, carried: u64) -> Result<u64, StoreError> {
    match store.truncate(carried) {
        Ok(()) => Ok(carried),
        Err(StoreError::Corrupt { segment }) => {
            let kept = segment * ITEMS_PER_SEGMENT + store.intact(segment)?.len() as u64;
            store.truncate(kept)?;
            Ok(kept)
        }
        Err(error) => Err(error),
    }
}

/// Appends a kept Lervo line at the index's end, named by its new position.
fn append_line(store: &mut ConversationStore, mut line: LervoNoticeItem) -> Result<(), StoreError> {
    let Ok(id) = Identifier::try_from(item_id(store.len()).as_str()) else {
        return Ok(());
    };
    line.item_id = id;
    if let Ok(record) = encode(&ConversationItem::from(line)) {
        store.append(&record)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
