//! Applies the cap on the conversation indexes in one directory that can be rebuilt.

use std::fs;
use std::io;
use std::path::Path;
use std::time::UNIX_EPOCH;

use lervo_session_core::retention::{IndexEntry, evictions};

const OPENED_MARKER: &str = "opened";

/// Marks the index in `directory` as opened now.
pub fn touch(directory: &Path) -> std::io::Result<()> {
    fs::create_dir_all(directory)?;
    fs::write(directory.join(OPENED_MARKER), [])
}

/// What applying the cap did.
#[derive(Debug, Default)]
pub struct Enforced {
    /// The indexes it removed.
    pub removed: Vec<String>,
    /// The indexes it could not remove, or not whole, and why. The next start tries them again.
    pub failed: Vec<(String, io::Error)>,
}

/// Removes the least recently opened indexes under `root` until those that can be rebuilt fit
/// within `cap` bytes. Indexes named in `keep` stay. An index `only_copy` answers `true` for
/// stays too and takes nothing from the cap, so what cannot be rebuilt never pushes out what can.
/// An index that cannot be removed hides none of the removals beside it.
pub fn enforce(
    root: &Path,
    cap: u64,
    keep: &[&str],
    only_copy: impl Fn(&Path) -> io::Result<bool>,
) -> io::Result<Enforced> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if !present(entry.file_type())?.is_some_and(|kind| kind.is_dir()) {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if present(only_copy(&entry.path()))?.unwrap_or(false) {
            continue;
        }
        let Some(bytes) = directory_bytes(&entry.path())? else {
            continue;
        };
        entries.push(IndexEntry {
            bytes,
            opened_at: opened_at(&entry.path()),
            name,
        });
    }
    let mut enforced = Enforced::default();
    for name in evictions(entries, cap, keep) {
        match present(fs::remove_dir_all(root.join(&name))) {
            Ok(_) => enforced.removed.push(name),
            Err(error) => enforced.failed.push((name, error)),
        }
    }
    Ok(enforced)
}

/// The bytes of the files in `directory`, or `None` when the directory is gone.
pub fn directory_bytes(directory: &Path) -> io::Result<Option<u64>> {
    let Some(files) = present(fs::read_dir(directory))? else {
        return Ok(None);
    };
    let mut bytes = 0;
    for entry in files {
        let Some(metadata) = present(entry.and_then(|entry| entry.metadata()))? else {
            continue;
        };
        if metadata.is_file() {
            bytes += metadata.len();
        }
    }
    Ok(Some(bytes))
}

/// What `read` found, or `None` when it was gone. Starts that run at once share the directory
/// of all indexes, so another start may remove what a listing named before it is read.
fn present<T>(read: io::Result<T>) -> io::Result<Option<T>> {
    match read {
        Ok(found) => Ok(Some(found)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Milliseconds since the epoch of the last open, or 0 when the marker is missing.
fn opened_at(directory: &Path) -> u64 {
    fs::metadata(directory.join(OPENED_MARKER))
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

#[cfg(test)]
mod tests {
    use super::directory_bytes;

    #[test]
    fn an_index_removed_after_the_listing_counts_as_gone() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(
            directory_bytes(&root.path().join("ses_gone")).unwrap(),
            None
        );
        assert_eq!(directory_bytes(root.path()).unwrap(), Some(0));
    }
}
