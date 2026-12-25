//! The cap on the indexes that can be rebuilt, applied with what a carry leaves (ADR-0821,
//! ADR-0910). The core removes a continued session's transcript once the next session has run, so
//! an index that carried items holds the only copy of them: no cap removes it. The core may
//! remove that transcript before the carry is made, so an index a carry still waits for may be
//! such a copy already, and nothing here can tell: it stays, and so does the carry's record,
//! until the carry is done. Only a record with no index left to carry is bounded, at
//! `MAX_WAITING_CARRIES`.

use std::fs;
use std::io;
use std::path::Path;

use lervo_session_store::retention::{self, Enforced};

use super::MARKER;
use super::awaiting::{forget, waiting};

/// Carries with no index on disk that may wait at once; the most recently recorded stay.
const MAX_WAITING_CARRIES: usize = 256;

/// What applying the cap removed.
#[derive(Debug, Default)]
pub(crate) struct Capped {
    /// The indexes the cap removed, and those it could not.
    pub(crate) indexes: Enforced,
    /// The sessions whose carries were dropped: more than `MAX_WAITING_CARRIES` had no index.
    pub(crate) carries: Vec<String>,
}

/// Removes the least recently opened indexes under `root` until those that can be rebuilt fit
/// within `cap` bytes, and the oldest carries with no index past `MAX_WAITING_CARRIES`. Never
/// removes an index named in `keep`, one that holds carried items, or one a carry waits for.
pub(crate) fn enforce_cap(root: &Path, cap: u64, keep: &[&str]) -> io::Result<Capped> {
    let (mut waits, mut without_index) = (Vec::new(), Vec::new());
    for carry in waiting(root)? {
        let mut on_disk = false;
        for index in &carry.indexes {
            on_disk |= root.join(index).try_exists()?;
        }
        if on_disk {
            waits.push(carry);
        } else {
            without_index.push(carry);
        }
    }
    let mut capped = Capped::default();
    for carry in without_index.into_iter().skip(MAX_WAITING_CARRIES) {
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
