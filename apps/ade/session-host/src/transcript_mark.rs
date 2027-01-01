//! The core's mark of a native index's last transcript read (ADR-0824), kept beside the index so
//! the next open reads only what the transcript gained after it. Like the carried marker, the file
//! is named for the session whose index it describes: an index carried to another session keeps
//! no mark that names the earlier session's transcript.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::Path;

use serde_json::{Value, json};

/// The prefix of the mark file, which ends with the session whose index it describes.
const PREFIX: &str = "resume";

/// The suffix of a mark written whole before it takes its name.
const STAGED_SUFFIX: &str = ".staged";

/// The field of a mark whose session ran in a terminal since, which writes no index.
const RAN_IN_TERMINAL: &str = "ranInTerminal";

/// Where the index stands against its session's transcript.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Resume {
    /// The core's mark, opaque here, which the next read sends as `after`.
    pub(crate) after: String,
    /// How many leading items of the index hold everything of the transcript before the mark,
    /// with the Lervo lines among them and the items carried before them.
    pub(crate) kept: u64,
}

/// The mark of the index in `directory`, or `None` when it has none. A file that does not hold
/// one is `InvalidData`.
pub(crate) fn read(directory: &Path) -> io::Result<Option<Resume>> {
    let bytes = match fs::read(directory.join(name(directory))) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let unreadable = || io::Error::new(io::ErrorKind::InvalidData, "transcript_mark_unreadable");
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| unreadable())?;
    let after = value
        .get("after")
        .and_then(Value::as_str)
        .filter(|after| !after.is_empty())
        .ok_or_else(unreadable)?;
    let kept = value
        .get("kept")
        .and_then(Value::as_u64)
        .ok_or_else(unreadable)?;
    Ok(Some(Resume {
        after: after.to_owned(),
        kept,
    }))
}

/// The mark of the index in `directory`, as `read` gives it. A file that does not hold one is
/// removed before its error returns, so only the open that found it passes over it.
pub(crate) fn read_or_remove(directory: &Path) -> io::Result<Option<Resume>> {
    read(directory).or_else(|unreadable| remove(directory).and(Err(unreadable)))
}

/// Records the mark of the index in `directory`, whole, so a reader never sees part.
pub(crate) fn write(directory: &Path, resume: &Resume) -> io::Result<()> {
    write_whole(
        directory,
        &json!({ "after": resume.after, "kept": resume.kept }),
    )
}

fn write_whole(directory: &Path, mark: &Value) -> io::Result<()> {
    let name = name(directory);
    let mut staged = name.clone();
    staged.push(STAGED_SUFFIX);
    let staged = directory.join(staged);
    fs::write(&staged, mark.to_string())?;
    fs::rename(staged, directory.join(name))
}

/// Notes in the mark of the index in `directory`, when it has one, that its session runs in a
/// terminal: what is said there reaches the transcript alone until an open reads it. The next open
/// still reads on from the mark, and writes a new one without the note.
pub(crate) fn note_terminal(directory: &Path) -> io::Result<()> {
    let Some(resume) = read(directory)? else {
        return Ok(());
    };
    let mark = json!({ "after": resume.after, "kept": resume.kept, RAN_IN_TERMINAL: true });
    write_whole(directory, &mark)
}

/// Whether the session ran in a terminal since the mark in `directory` was written.
pub(crate) fn ran_in_terminal(directory: &Path) -> bool {
    fs::read(directory.join(name(directory)))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .is_some_and(|mark| mark.get(RAN_IN_TERMINAL) == Some(&Value::Bool(true)))
}

/// Drops the mark of the index in `directory`, so its next open reads the transcript whole, and
/// tells whether it had one.
pub(crate) fn remove(directory: &Path) -> io::Result<bool> {
    match fs::remove_file(directory.join(name(directory))) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn name(directory: &Path) -> OsString {
    let mut name = OsString::from(PREFIX);
    name.push(".");
    name.push(directory.file_name().unwrap_or(OsStr::new("")));
    name
}

#[cfg(test)]
mod tests {
    use super::{Resume, read, read_or_remove, remove, write};

    #[test]
    fn keeps_one_mark_per_session_and_reads_none_for_another() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("ses_later");
        std::fs::create_dir(&directory).unwrap();
        assert_eq!(read(&directory).unwrap(), None);

        let resume = Resume {
            after: "mark".to_owned(),
            kept: 7,
        };
        write(&directory, &resume).unwrap();
        assert_eq!(read(&directory).unwrap(), Some(resume));

        // The index moves to another session's name, as a carry renames it.
        let moved = root.path().join("ses_next");
        std::fs::rename(&directory, &moved).unwrap();
        assert_eq!(read(&moved).unwrap(), None);

        assert!(!remove(&moved).unwrap());
        std::fs::write(moved.join("resume.ses_next"), "{\"after\":\"\"}").unwrap();
        assert_eq!(
            read(&moved).unwrap_err().kind(),
            std::io::ErrorKind::InvalidData
        );
        assert!(remove(&moved).unwrap());
        assert_eq!(read(&moved).unwrap(), None);
    }

    #[test]
    fn removes_a_mark_it_cannot_read_and_keeps_one_it_can() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("ses_1");
        std::fs::create_dir(&directory).unwrap();
        assert_eq!(read_or_remove(&directory).unwrap(), None);

        let resume = Resume {
            after: "mark".to_owned(),
            kept: 2,
        };
        write(&directory, &resume).unwrap();
        assert_eq!(read_or_remove(&directory).unwrap(), Some(resume.clone()));
        assert_eq!(read(&directory).unwrap(), Some(resume));

        std::fs::write(directory.join("resume.ses_1"), "not a mark").unwrap();
        assert_eq!(
            read_or_remove(&directory).unwrap_err().kind(),
            std::io::ErrorKind::InvalidData
        );
        assert!(!directory.join("resume.ses_1").exists());
        assert_eq!(read_or_remove(&directory).unwrap(), None);
    }
}
