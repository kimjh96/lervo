//! Which earlier session a session has yet to carry. The core names `continues` only on the
//! launch that starts the new session, so the session host keeps it beside the indexes until the
//! carry is done: every later start of that session carries it, whatever its launch names.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::Path;
use std::time::SystemTime;

use super::{REPLACED_SUFFIX, STAGED_SUFFIX, STAGING_SUFFIX};

/// The prefix of the file under the index root that names the session a session continues.
const RECORD: &str = "continues.";

/// The session `session` has yet to carry: the one its launch names, kept from now on, or the one
/// an earlier launch named. A launch that names the session itself names nothing.
pub(crate) fn resolve(
    root: &Path,
    session: &str,
    named: Option<&str>,
) -> io::Result<Option<String>> {
    match named {
        Some(continues) if continues != session => {
            keep(root, session, continues)?;
            Ok(Some(continues.to_owned()))
        }
        _ => recall(root, session),
    }
}

/// The carries a start of `session` makes, oldest first, so the lane keeps its order: its own,
/// from `continues`, after the carries the sessions before it never finished. A session that
/// rotated to a later one never starts again, so the latest session takes them on.
pub(crate) fn chain(
    root: &Path,
    session: &str,
    continues: &str,
) -> io::Result<Vec<(String, String)>> {
    let mut links = vec![(session.to_owned(), continues.to_owned())];
    let mut seen = HashSet::from([session.to_owned()]);
    let mut later = continues.to_owned();
    loop {
        seen.insert(later.clone());
        // A record that names a session already in the chain would carry the lane into itself.
        let Some(earlier) = recall(root, &later)?.filter(|earlier| !seen.contains(earlier)) else {
            break;
        };
        links.push((later, earlier.clone()));
        later = earlier;
    }
    links.reverse();
    Ok(links)
}

/// Drops the record once `session` carried what it continues.
pub(crate) fn forget(root: &Path, session: &str) -> io::Result<()> {
    match fs::remove_file(root.join(format!("{RECORD}{session}"))) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// A carry that waits for a start of its session, and the indexes it needs until then.
pub(crate) struct Waiting {
    pub(crate) session: String,
    /// The earlier index, and what a join that stopped left of the session's index.
    pub(crate) indexes: Vec<String>,
    recorded: SystemTime,
}

/// The carries that wait, the most recently recorded first.
pub(crate) fn waiting(root: &Path) -> io::Result<Vec<Waiting>> {
    let mut carries = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(session) = name.to_str().and_then(|name| name.strip_prefix(RECORD)) else {
            continue;
        };
        if session.ends_with(STAGED_SUFFIX) {
            continue;
        }
        // Starts that run at once share this directory, so another start may have dropped the
        // record since the listing named it: that carry no longer waits.
        let Some(recorded) = recorded(&entry.path())? else {
            continue;
        };
        let mut indexes = Vec::with_capacity(3);
        if let Some(continues) = recall(root, session)? {
            indexes.push(continues);
        }
        indexes.push(format!("{session}{STAGING_SUFFIX}"));
        indexes.push(format!("{session}{REPLACED_SUFFIX}"));
        carries.push(Waiting {
            session: session.to_owned(),
            indexes,
            recorded,
        });
    }
    carries.sort_by(|a, b| {
        b.recorded
            .cmp(&a.recorded)
            .then_with(|| a.session.cmp(&b.session))
    });
    Ok(carries)
}

/// When the record at `path` was written, or `None` when it is gone.
fn recorded(path: &Path) -> io::Result<Option<SystemTime>> {
    match fs::metadata(path).and_then(|metadata| metadata.modified()) {
        Ok(recorded) => Ok(Some(recorded)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn keep(root: &Path, session: &str, continues: &str) -> io::Result<()> {
    if recall(root, session)?.as_deref() == Some(continues) {
        return Ok(());
    }
    fs::create_dir_all(root)?;
    let record = root.join(format!("{RECORD}{session}"));
    let staged = root.join(format!("{RECORD}{session}{STAGED_SUFFIX}"));
    fs::write(&staged, continues)?;
    fs::rename(staged, record)
}

fn recall(root: &Path, session: &str) -> io::Result<Option<String>> {
    match fs::read_to_string(root.join(format!("{RECORD}{session}"))) {
        Ok(continues) if !continues.is_empty() => Ok(Some(continues)),
        Ok(_) => Ok(None),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::recorded;

    #[test]
    fn a_record_dropped_after_the_listing_no_longer_waits() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(
            recorded(&root.path().join("continues.ses_gone")).unwrap(),
            None
        );
        assert!(recorded(root.path()).unwrap().is_some());
    }
}
