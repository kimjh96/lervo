//! Joining the earlier index before the items the session's index already holds, as a whole new
//! index that takes the session's place only once it is complete.

use std::fs;
use std::io;
use std::path::Path;

use lervo_session_core::paging::{ITEMS_PER_SEGMENT, item_id};
use lervo_session_protocol::codec::{decode_record, encode};
use lervo_session_store::{ConversationStore, StoreError};
use serde_json::Value;

use super::{Carried, NO_CACHE, REPLACED_SUFFIX, STAGING_SUFFIX, beside, mark_as, session_of};
use crate::images;

/// Builds the earlier index, then the session's own items, each renamed by its new position, with
/// the images of both, under the staging name. Its marker, written last, says the staging index
/// is whole; only then does it take the session's place. `own` counts the session's own carried
/// items, which stay carried after the earlier ones.
pub(super) fn join(
    earlier: &Path,
    directory: &Path,
    from: String,
    own: u64,
) -> Result<(), StoreError> {
    let staging = beside(directory, STAGING_SUFFIX);
    lervo_session_store::remove(&staging)?;
    let mut joined = ConversationStore::open(&staging, NO_CACHE)?;
    let count = append_all(&mut joined, earlier, u64::MAX)?;
    let count = count + append_all(&mut joined, directory, own)?;
    drop(joined);
    link_images(earlier, &staging)?;
    link_images(directory, &staging)?;
    mark_as(&staging, session_of(directory), &Carried { from, count })?;
    let replaced = beside(directory, REPLACED_SUFFIX);
    fs::rename(directory, &replaced)?;
    if let Err(error) = fs::rename(&staging, directory) {
        // The session's own index goes back, so the session never starts on an empty one.
        fs::rename(&replaced, directory)?;
        return Err(error.into());
    }
    lervo_session_store::remove(&replaced)?;
    lervo_session_store::remove(earlier)
}

/// Appends the items of the index in `from` to `joined` and returns how many of its first
/// `leading` items it appended. Of a damaged segment, the items before the damage are appended,
/// as a rebuild keeps them; an item that does not decode is left out.
fn append_all(
    joined: &mut ConversationStore,
    from: &Path,
    leading: u64,
) -> Result<u64, StoreError> {
    let mut source = ConversationStore::open(from, NO_CACHE)?;
    let mut appended = 0;
    let mut start = 0;
    while start < source.len() {
        let end = source.len().min(start + ITEMS_PER_SEGMENT);
        let records = match source.read(start, end) {
            Ok(records) => records,
            Err(StoreError::Corrupt { .. }) => source.intact(start / ITEMS_PER_SEGMENT)?,
            Err(error) => return Err(error),
        };
        for (position, record) in (start..).zip(records) {
            if append_renamed(joined, &record)? && position < leading {
                appended += 1;
            }
        }
        start = end;
    }
    Ok(appended)
}

/// Appends `record` at the end of `store`, its identifier naming its new position, and says
/// whether it did: a record that does not decode is left out.
fn append_renamed(store: &mut ConversationStore, record: &[u8]) -> Result<bool, StoreError> {
    let Ok(mut item) = decode_record::<Value>(record) else {
        return Ok(false);
    };
    let Some(fields) = item.as_object_mut() else {
        return Ok(false);
    };
    fields.insert("itemId".to_owned(), Value::String(item_id(store.len())));
    let Ok(renamed) = encode(&item) else {
        return Ok(false);
    };
    store.append(&renamed)?;
    Ok(true)
}

/// Links the images in `from` into `to`, copying where a link cannot be made. An image is named by
/// its bytes, so one already there is the same image, unless it was cut short: then the whole one
/// in `from` takes its place. The one there is unlinked, never written over, because it shares its
/// bytes with the index it came from.
fn link_images(from: &Path, to: &Path) -> io::Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if !name.to_string_lossy().starts_with(images::PREFIX) {
            continue;
        }
        let (source, target) = (entry.path(), to.join(&name));
        if target.exists() {
            if images::whole(&target) || !images::whole(&source) {
                continue;
            }
            fs::remove_file(&target)?;
        }
        if fs::hard_link(&source, &target).is_err() {
            fs::copy(&source, &target)?;
        }
    }
    Ok(())
}
