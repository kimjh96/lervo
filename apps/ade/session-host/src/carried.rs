//! Carrying a lane's conversation index to the session that continues its earlier one (ADR-0821).
//! The core starts a new session when the earlier one's provider record reaches its bound, and
//! the index is kept per session: without this, the lane would open on an empty conversation.
//! The carried items lead the new index, and its marker counts them, so a rebuild from the new
//! session's transcript, which never held them, keeps them.
//!
//! Every step leaves either the earlier index or the whole carried one: the marker is named for
//! the session whose index counts it, so it can be written before the rename that moves the
//! items, and a join that stopped between its renames is finished or undone by the next carry.
//! The session to carry is kept until the carry is done, so the next start of the session makes
//! that carry even when its launch names no `continues`.

mod awaiting;
mod capped;
mod limit;
mod merge;

pub(crate) use awaiting::{chain, forget, resolve};
pub(crate) use capped::enforce_cap;
pub(crate) use limit::{Outcome, Pass};

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use lervo_session_store::{ConversationStore, StoreError};
use serde_json::{Value, json};

/// The prefix of the marker file, which ends with the session whose index it counts.
const MARKER: &str = "carried";

/// Carrying reads each segment once, so it keeps none in memory.
const NO_CACHE: usize = 0;

/// The suffix of a marker written whole before it takes its name.
const STAGED_SUFFIX: &str = ".staged";

/// The suffix of the index a join builds before it takes the session's place.
const STAGING_SUFFIX: &str = ".carrying";

/// The suffix of the session's own index while the joined one takes its place.
const REPLACED_SUFFIX: &str = ".replaced";

/// The leading items of an index that came from the session its session continues.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Carried {
    /// The session whose index they came from.
    pub(crate) from: String,
    /// How many leading items came from it, and from the sessions it continued.
    pub(crate) count: u64,
}

/// The carried part of the index in `directory`, or `None` when it carried nothing. Only the
/// marker named for the index's own session counts: one named for another session was written
/// before this index took that session's place. A marker that does not hold a count is
/// `InvalidData`.
pub(crate) fn carried(directory: &Path) -> io::Result<Option<Carried>> {
    carried_as(directory, session_of(directory))
}

/// Records the carried part of the index in `directory`.
pub(crate) fn mark(directory: &Path, carried: &Carried) -> io::Result<()> {
    mark_as(directory, session_of(directory), carried)
}

fn carried_as(directory: &Path, session: &OsStr) -> io::Result<Option<Carried>> {
    let bytes = match fs::read(directory.join(marker(session))) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let unreadable = || io::Error::new(io::ErrorKind::InvalidData, "carried_marker_unreadable");
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| unreadable())?;
    let from = value
        .get("from")
        .and_then(Value::as_str)
        .ok_or_else(unreadable)?;
    let count = value
        .get("count")
        .and_then(Value::as_u64)
        .ok_or_else(unreadable)?;
    Ok(Some(Carried {
        from: from.to_owned(),
        count,
    }))
}

/// Writes the marker for `session`'s index into `directory`, whole, so a reader never sees part.
fn mark_as(directory: &Path, session: &OsStr, carried: &Carried) -> io::Result<()> {
    let name = marker(session);
    let mut staged = name.clone();
    staged.push(STAGED_SUFFIX);
    let staged = directory.join(staged);
    let text = json!({ "from": carried.from, "count": carried.count }).to_string();
    fs::write(&staged, text)?;
    fs::rename(staged, directory.join(name))
}

fn marker(session: &OsStr) -> OsString {
    let mut name = OsString::from(MARKER);
    name.push(".");
    name.push(session);
    name
}

fn session_of(directory: &Path) -> &OsStr {
    directory.file_name().unwrap_or_default()
}

fn beside(directory: &Path, suffix: &str) -> PathBuf {
    let mut name = OsString::from(directory.as_os_str());
    name.push(suffix);
    PathBuf::from(name)
}

/// Whether `session`'s index under `root` has yet to carry the index of `continues`. It first
/// finishes or undoes a join that stopped between its renames.
pub(crate) fn pending(root: &Path, session: &str, continues: &str) -> Result<bool, StoreError> {
    if continues == session {
        return Ok(false);
    }
    let directory = root.join(session);
    settle(&directory)?;
    Ok(carried(&directory)?.is_none_or(|carried| carried.from != continues))
}

/// Carries the index of `continues` under `root` to `session`'s, so the lane shows the earlier
/// session's items before its own. The marker names the session it carried, so a launch that
/// names the same `continues` again changes nothing. Once carried, what a stopped carry left of
/// the earlier index goes, and so does the record that the session has it to carry, and it returns
/// `true`. Without an earlier index, nothing is carried, the record stays, and it returns `false`.
pub(crate) fn carry(root: &Path, session: &str, continues: &str) -> Result<bool, StoreError> {
    if continues == session {
        awaiting::forget(root, session)?;
        return Ok(true);
    }
    let earlier = root.join(continues);
    if pending(root, session, continues)? {
        if !earlier.is_dir() {
            return Ok(false);
        }
        carry_index(&earlier, root, session, continues)?;
    }
    lervo_session_store::remove(&earlier)?;
    awaiting::forget(root, session)?;
    Ok(true)
}

fn carry_index(
    earlier: &Path,
    root: &Path,
    session: &str,
    continues: &str,
) -> Result<(), StoreError> {
    // Opening for writing first drops a torn final record, so the count is what reads back.
    let count = ConversationStore::open(earlier, NO_CACHE)?.len();
    let directory = root.join(session);
    let held =
        ConversationStore::open_read_only(&directory, NO_CACHE)?.map_or(0, |store| store.len());
    let from = continues.to_owned();
    if held > 0 {
        let own = carried(&directory)?.map_or(0, |carried| carried.count);
        return merge::join(earlier, &directory, from, own);
    }
    // The marker is in place before the one rename that moves the items, so they move together.
    // The earlier session's transcript mark names no point of this session's transcript.
    crate::transcript_mark::remove(earlier)?;
    mark_as(earlier, OsStr::new(session), &Carried { from, count })?;
    lervo_session_store::remove(&directory)?;
    fs::rename(earlier, &directory)?;
    Ok(())
}

/// Finishes a join that moved the session's own index aside while its whole index waits under
/// its staging name: whatever took the session's place since was rebuilt from the session's own
/// transcript, which the next native open reads again. A staging index whose join never moved the
/// session's index aside may miss what the session appended since, so it goes, and the next carry
/// joins again from the earlier index, which a join removes last.
fn settle(directory: &Path) -> Result<(), StoreError> {
    let staging = beside(directory, STAGING_SUFFIX);
    let replaced = beside(directory, REPLACED_SUFFIX);
    if replaced.is_dir() {
        if carried_as(&staging, session_of(directory))?.is_some() {
            lervo_session_store::remove(directory)?;
            fs::rename(&staging, directory)?;
        } else if !directory.exists() {
            fs::rename(&replaced, directory)?;
        }
    }
    lervo_session_store::remove(&staging)?;
    lervo_session_store::remove(&replaced)
}

#[cfg(test)]
mod tests;
