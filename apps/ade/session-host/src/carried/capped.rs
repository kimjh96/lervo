//! The cap on the indexes that can be rebuilt, applied with what a carry leaves (ADR-0821,
//! ADR-0910). The core removes a continued session's transcript once the next session has run, so
//! an index that carried items holds the only copy of them: no cap removes it. An index a carry
//! still waits for may be such a copy already, so it stays until the carry is done. At most
//! `MAX_WAITING_CARRIES` wait at once, so the records of lanes whose last session never starts
//! again stay bounded. Such a lane's transcript is still there, because only a later start of
//! that session removes it, so its index can be rebuilt and goes back under the cap.

use std::fs;
use std::io;
use std::path::Path;

use lervo_session_store::retention;

use super::MARKER;
use super::awaiting::{forget, waiting};

/// Carries that may wait at once; the most recently recorded stay.
const MAX_WAITING_CARRIES: usize = 256;

/// What applying the cap removed.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Capped {
    /// The indexes the cap removed.
    pub(crate) indexes: Vec<String>,
    /// The sessions whose carries were dropped, because more than `MAX_WAITING_CARRIES` waited.
    pub(crate) carries: Vec<String>,
}

/// Removes the least recently opened indexes under `root` until those that can be rebuilt fit
/// within `cap` bytes, and the oldest carries past `MAX_WAITING_CARRIES`. Never removes an index
/// named in `keep`, one that holds carried items, or one a carry waits for.
pub(crate) fn enforce_cap(root: &Path, cap: u64, keep: &[&str]) -> io::Result<Capped> {
    let mut waits = waiting(root)?;
    let mut capped = Capped::default();
    for carry in waits.split_off(waits.len().min(MAX_WAITING_CARRIES)) {
        forget(root, &carry.session)?;
        capped.carries.push(carry.session);
    }
    capped.indexes = retention::enforce(root, cap, keep, |directory| {
        let waited = waits
            .iter()
            .flat_map(|carry| &carry.indexes)
            .any(|index| directory.ends_with(index));
        Ok(waited || holds_carried(directory)?)
    })?;
    Ok(capped)
}

/// Whether the index in `directory` has a carry's marker, whichever session it is named for and
/// whether or not it can be read: a join or a rename that stopped leaves carried items under
/// another name, and a damaged marker says nothing about the items.
fn holds_carried(directory: &Path) -> io::Result<bool> {
    for entry in fs::read_dir(directory)? {
        let name = entry?.file_name();
        let marked = name
            .as_encoded_bytes()
            .strip_prefix(MARKER.as_bytes())
            .is_some_and(|rest| rest.starts_with(b"."));
        if marked {
            return Ok(true);
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests;
