//! The cap on all indexes, applied with the carries that still wait (ADR-0821). Their indexes go
//! only after every other index, so a lane keeps its conversation while the cap allows. A carry
//! whose index the cap removed can never be made whole, so it goes with its record. At most
//! `MAX_WAITING_CARRIES` wait at once, so the records of lanes whose last session never starts
//! again stay bounded too.

use std::io;
use std::path::Path;

use lervo_session_store::retention;

use super::awaiting::{forget, waiting};

/// Carries that may wait at once; the most recently recorded stay.
const MAX_WAITING_CARRIES: usize = 256;

/// Why a carry was dropped before it was made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Dropped {
    /// The cap on all indexes removed an index the carry needs.
    IndexCap,
    /// More carries waited than `MAX_WAITING_CARRIES`, and this one was among the oldest.
    WaitingBound,
}

impl Dropped {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::IndexCap => "index_cap",
            Self::WaitingBound => "waiting_bound",
        }
    }
}

/// Removes the least recently opened indexes under `root` until all fit within `cap` bytes,
/// never those named in `keep` and those a carry waits for last, and drops the carries this
/// leaves without an index. Returns the sessions whose carries it dropped, and why.
pub(crate) fn enforce_cap(
    root: &Path,
    cap: u64,
    keep: &[&str],
) -> io::Result<Vec<(String, Dropped)>> {
    let mut carries = waiting(root)?;
    let mut dropped = Vec::new();
    for carry in carries.split_off(carries.len().min(MAX_WAITING_CARRIES)) {
        forget(root, &carry.session)?;
        dropped.push((carry.session, Dropped::WaitingBound));
    }
    let held: Vec<&str> = carries
        .iter()
        .flat_map(|carry| carry.indexes.iter().map(String::as_str))
        .collect();
    let removed = retention::enforce(root, cap, keep, &held)?;
    for carry in carries {
        if carry.indexes.iter().any(|index| removed.contains(index)) {
            forget(root, &carry.session)?;
            dropped.push((carry.session, Dropped::IndexCap));
        }
    }
    Ok(dropped)
}

#[cfg(test)]
mod tests;
