//! What one program of the session host leaves for the next one of the same process: a file only
//! its owner reads, which the next program removes as it reads it. It holds the text of turns that
//! wait, so it never outlives the takeover.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

use lervo_session_stream::LentFile;
use serde::{Deserialize, Serialize};

use crate::claims::LentClaim;
use crate::native::CarriedNative;
use crate::rooms::CarriedRoom;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Record {
    /// The process both programs run in. The numbers of open files mean nothing in another one.
    pid: u32,
    /// The session host's own lock, never let go.
    pub(crate) lock: LentFile,
    pub(crate) carried: Carried,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Carried {
    pub(crate) claims: Vec<LentClaim>,
    /// Channels only grow, so the next program goes on above every one used.
    pub(crate) next_channel: u32,
    pub(crate) room: CarriedRoom,
    /// The last program's own core processes, which end by themselves.
    pub(crate) core: Vec<u32>,
    pub(crate) sessions: Vec<CarriedSession>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CarriedSession {
    /// The workspace whose own session this is; none for an agent that joined the conversation.
    pub(crate) workspace: Option<String>,
    pub(crate) channel: u32,
    pub(crate) native: CarriedNative,
}

/// Why the next program cannot go on from the record.
#[derive(Debug, thiserror::Error)]
pub enum RecordError {
    #[error("record_unreadable")]
    Unreadable(#[from] io::Error),
    #[error("record_invalid")]
    Invalid(#[from] serde_json::Error),
    /// Another process wrote it.
    #[error("record_of_another_process")]
    Stale,
}

impl Record {
    pub(crate) fn new(lock: LentFile, carried: Carried) -> Self {
        Self {
            pid: std::process::id(),
            lock,
            carried,
        }
    }

    pub(crate) fn write(&self, path: &Path) -> io::Result<()> {
        let temporary = path.with_extension("tmp");
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let written = options
            .open(&temporary)
            .and_then(|mut file| file.write_all(&serde_json::to_vec(self)?))
            .and_then(|()| fs::rename(&temporary, path));
        if written.is_err() {
            discard(&temporary);
        }
        written
    }

    /// Reads the record at `path` and removes it.
    pub(crate) fn take(path: &Path) -> Result<Self, RecordError> {
        let text = fs::read(path);
        discard(path);
        let record: Self = serde_json::from_slice(&text?)?;
        if record.pid == std::process::id() {
            Ok(record)
        } else {
            Err(RecordError::Stale)
        }
    }

    /// Removes a record no program took, such as after the power failed.
    pub(crate) fn discard(path: &Path) {
        discard(path);
        discard(&path.with_extension("tmp"));
    }
}

/// A file that stays is never read for another process, so failing to remove it stops nothing.
fn discard(path: &Path) {
    let _ = fs::remove_file(path);
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs::File;
    use std::os::unix::fs::PermissionsExt;

    use lervo_session_stream::LentFile;

    use super::{Carried, Record, RecordError};

    fn record(directory: &tempfile::TempDir) -> Record {
        let lock = File::create(directory.path().join("lock"))
            .and_then(|file| LentFile::lend(&file))
            .unwrap_or_else(|error| panic!("{error}"));
        let carried = Carried {
            next_channel: 7,
            ..Carried::default()
        };
        Record::new(lock, carried)
    }

    #[test]
    fn is_read_once_and_only_by_its_owner() {
        let directory = tempfile::tempdir().unwrap_or_else(|error| panic!("{error}"));
        let path = directory.path().join("record.json");
        assert!(record(&directory).write(&path).is_ok());
        let mode = std::fs::metadata(&path).map(|file| file.permissions().mode() & 0o777);
        assert_eq!(mode.ok(), Some(0o600));
        let taken = Record::take(&path).map(|record| record.carried.next_channel);
        assert!(matches!(taken, Ok(7)));
        assert!(matches!(
            Record::take(&path),
            Err(RecordError::Unreadable(_))
        ));
    }

    #[test]
    fn of_another_process_is_refused_and_removed() {
        let directory = tempfile::tempdir().unwrap_or_else(|error| panic!("{error}"));
        let path = directory.path().join("record.json");
        let mut other = record(&directory);
        other.pid += 1;
        assert!(other.write(&path).is_ok());
        assert!(matches!(Record::take(&path), Err(RecordError::Stale)));
        assert!(!path.exists());
    }
}
