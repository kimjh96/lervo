//! Carrying a lane's conversation index to the session that continues its earlier one (ADR-0821).
//! The core starts a new session when the earlier one's provider record reaches its bound, and
//! the index is kept per session: without this, the lane would open on an empty conversation.
//! The carried items lead the new index, and its `carried` marker counts them, so a rebuild from
//! the new session's transcript, which never held them, keeps them.

use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use lervo_session_core::paging::{ITEMS_PER_SEGMENT, item_id};
use lervo_session_protocol::codec::{decode_record, encode};
use lervo_session_store::{ConversationStore, StoreError};
use serde_json::Value;

use crate::images;

/// The file that counts the leading items an index carried from the sessions it continues.
const MARKER: &str = "carried";

/// Carrying reads each segment once, so it keeps none in memory.
const NO_CACHE: usize = 0;

/// The suffix of the index a merge builds before it takes the session's place.
const STAGING_SUFFIX: &str = ".carrying";

/// How many leading items of the index in `directory` came from the sessions its session
/// continues: 0 when it carried none. A marker that does not hold a count is `InvalidData`.
pub(crate) fn carried(directory: &Path) -> io::Result<u64> {
    match fs::read_to_string(directory.join(MARKER)) {
        Ok(text) => text
            .trim()
            .parse()
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "carried_marker_unreadable")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(0),
        Err(error) => Err(error),
    }
}

/// Records that the index in `directory` carries its first `count` items, replacing the marker
/// whole so a reader never sees a partial count.
pub(crate) fn mark(directory: &Path, count: u64) -> io::Result<()> {
    let staged = directory.join(format!("{MARKER}{STAGING_SUFFIX}"));
    fs::write(&staged, count.to_string())?;
    fs::rename(staged, directory.join(MARKER))
}

/// Carries the index of `continues` under `root` to `session`'s, so the lane shows the earlier
/// session's items before its own. Once carried, the earlier index is gone, so a launch that names
/// the same `continues` again, such as a join while the session runs, changes nothing.
pub(crate) fn carry(root: &Path, session: &str, continues: &str) -> Result<(), StoreError> {
    let earlier = root.join(continues);
    if continues == session || !earlier.is_dir() {
        return Ok(());
    }
    // Opening for writing first drops a torn final record, so the count is what reads back.
    let count = ConversationStore::open(&earlier, NO_CACHE)?.len();
    let directory = root.join(session);
    let held =
        ConversationStore::open_read_only(&directory, NO_CACHE)?.map_or(0, |store| store.len());
    if held == 0 {
        lervo_session_store::remove(&directory)?;
        fs::rename(&earlier, &directory)?;
    } else {
        let own = carried(&directory)?;
        merge(&earlier, &directory)?;
        // What the new index carried itself now follows the earlier items, still carried.
        return Ok(mark(&directory, count + own)?);
    }
    Ok(mark(&directory, count)?)
}

/// Puts the earlier index before the items `directory` already holds, each renamed by its new
/// position, with the images of both. The earlier index becomes the staging index first, so an
/// interrupted merge never carries the same items twice; the staging index it leaves behind is
/// opened by no session, and the cap on all indexes removes it first.
fn merge(earlier: &Path, directory: &Path) -> Result<(), StoreError> {
    let staging = staging(directory);
    lervo_session_store::remove(&staging)?;
    fs::rename(earlier, &staging)?;
    let mut combined = ConversationStore::open(&staging, NO_CACHE)?;
    let mut later = ConversationStore::open(directory, NO_CACHE)?;
    let mut start = 0;
    while start < later.len() {
        let end = later.len().min(start + ITEMS_PER_SEGMENT);
        // A damaged segment of the later index is left to the rebuild from its transcript.
        if let Ok(records) = later.read(start, end) {
            for record in records {
                append_renamed(&mut combined, &record)?;
            }
        }
        start = end;
    }
    drop((combined, later));
    move_images(directory, &staging)?;
    lervo_session_store::remove(directory)?;
    fs::rename(&staging, directory)?;
    Ok(())
}

fn staging(directory: &Path) -> PathBuf {
    let mut name = OsString::from(directory.as_os_str());
    name.push(STAGING_SUFFIX);
    PathBuf::from(name)
}

/// Appends `record` at the end of `store`, its identifier naming its new position. A record that
/// does not decode is left to the rebuild, as a damaged one is.
fn append_renamed(store: &mut ConversationStore, record: &[u8]) -> Result<(), StoreError> {
    let Ok(mut item) = decode_record::<Value>(record) else {
        return Ok(());
    };
    let Some(fields) = item.as_object_mut() else {
        return Ok(());
    };
    fields.insert("itemId".to_owned(), Value::String(item_id(store.len())));
    if let Ok(renamed) = encode(&item) {
        store.append(&renamed)?;
    }
    Ok(())
}

/// Moves the images in `from` to `to`. An image is named by its bytes, so one already there is the
/// same image.
fn move_images(from: &Path, to: &Path) -> io::Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if !name.to_string_lossy().starts_with(images::PREFIX) || to.join(&name).exists() {
            continue;
        }
        fs::rename(entry.path(), to.join(&name))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use lervo_session_core::transcript::{Content, Input, Item};
    use lervo_session_protocol::codec::{decode_record, encode};
    use lervo_session_store::ConversationStore;
    use serde_json::Value;

    use super::{carried, carry};
    use crate::items::to_wire;
    use crate::rebuild::{open_synced, projected};

    fn message(text: &str) -> Content {
        Content::AgentMessage(text.to_owned())
    }

    fn said(text: &str, created_at_ms: u64) -> Input {
        Input::Item {
            content: message(text),
            created_at_ms,
        }
    }

    /// Writes an index at `path` of one agent message per text, as a live session would have.
    fn index(path: &Path, texts: &[&str]) {
        let mut store = ConversationStore::open(path, 0).unwrap();
        for (at, text) in (0..).zip(texts) {
            let item = Item {
                position: store.len(),
                created_at_ms: at,
                content: message(text),
                streaming: false,
            };
            store
                .append(&encode(&to_wire(&item).unwrap()).unwrap())
                .unwrap();
        }
    }

    /// Each item's text, and whether its identifier names its position.
    fn texts(store: &mut ConversationStore) -> Vec<(String, bool)> {
        let records = store.read(0, store.len()).unwrap();
        records
            .iter()
            .enumerate()
            .map(|(position, record)| {
                let item: Value = decode_record(record).unwrap();
                let text = item["text"].as_str().unwrap_or_default().to_owned();
                (text, item["itemId"] == format!("i{position:x}"))
            })
            .collect()
    }

    fn named(all: &[&str]) -> Vec<(String, bool)> {
        all.iter().map(|text| ((*text).to_owned(), true)).collect()
    }

    #[test]
    fn carries_the_earlier_index_once_and_a_rebuild_keeps_it() {
        let root = tempfile::tempdir().unwrap();
        index(
            &root.path().join("ses_1"),
            &["before the bound", "its answer"],
        );
        carry(root.path(), "ses_2", "ses_1").unwrap();
        assert!(!root.path().join("ses_1").exists());
        let directory = root.path().join("ses_2");
        assert_eq!(carried(&directory).unwrap(), 2);

        // The new session's transcript holds only its own turns, and the rebuild keeps the rest.
        let mut store =
            open_synced(&directory, 1024, Some(projected(vec![said("after", 10)]))).unwrap();
        assert_eq!(
            texts(&mut store),
            named(&["before the bound", "its answer", "after"])
        );
        drop(store);

        // A join while the session runs names the same earlier session again: nothing moves.
        carry(root.path(), "ses_2", "ses_1").unwrap();
        let transcript = vec![said("after", 10), said("and more", 11)];
        let mut store = open_synced(&directory, 1024, Some(projected(transcript))).unwrap();
        assert_eq!(
            texts(&mut store),
            named(&["before the bound", "its answer", "after", "and more"])
        );
        assert_eq!(carried(&directory).unwrap(), 2);
    }

    #[test]
    fn puts_the_earlier_index_before_the_items_the_session_already_holds() {
        let root = tempfile::tempdir().unwrap();
        index(&root.path().join("ses_1"), &["earlier"]);
        let directory = root.path().join("ses_2");
        index(&directory, &["already here"]);
        let image = format!("{}held.png", crate::images::PREFIX);
        std::fs::write(directory.join(&image), b"png").unwrap();

        carry(root.path(), "ses_2", "ses_1").unwrap();
        assert!(!root.path().join("ses_1").exists());
        assert!(!root.path().join("ses_2.carrying").exists());
        assert!(directory.join(&image).exists());
        assert_eq!(carried(&directory).unwrap(), 1);
        let mut store = ConversationStore::open(&directory, 0).unwrap();
        assert_eq!(texts(&mut store), named(&["earlier", "already here"]));
    }

    #[test]
    fn carries_nothing_without_an_earlier_index() {
        let root = tempfile::tempdir().unwrap();
        index(&root.path().join("ses_2"), &["own"]);
        carry(root.path(), "ses_2", "ses_1").unwrap();
        carry(root.path(), "ses_2", "ses_2").unwrap();
        assert_eq!(carried(&root.path().join("ses_2")).unwrap(), 0);
    }
}
