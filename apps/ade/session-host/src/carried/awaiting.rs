//! Which earlier session a session has yet to carry. The core names `continues` only on the
//! launch that starts the new session, so the session host keeps it beside the indexes until the
//! carry is done: every later start of that session carries it, whatever its launch names.

use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::Path;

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

/// The indexes the cap on all indexes must keep while a carry waits: each earlier index, and what
/// a join that stopped left of its session's index.
pub(crate) fn awaited(root: &Path) -> io::Result<Vec<String>> {
    let mut names = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(session) = name.to_str().and_then(|name| name.strip_prefix(RECORD)) else {
            continue;
        };
        if session.ends_with(STAGED_SUFFIX) {
            continue;
        }
        if let Some(continues) = recall(root, session)? {
            names.push(continues);
        }
        names.push(format!("{session}{STAGING_SUFFIX}"));
        names.push(format!("{session}{REPLACED_SUFFIX}"));
    }
    Ok(names)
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
