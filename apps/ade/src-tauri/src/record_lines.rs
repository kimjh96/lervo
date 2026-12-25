//! How the shell writes a record it keeps on this computer: JSON lines in a bounded log that several
//! apps may share.

use std::fs::File;
use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

use lervo_bounded_log::BoundedLog;
use serde::Serialize;

/// How long a write waits for the app that holds the log. The interface calls at most once a second,
/// so no call waits behind another.
const LOCK_WAIT: Duration = Duration::from_millis(500);
/// How long a write that waits leaves between two tries.
const LOCK_RETRY: Duration = Duration::from_millis(10);

/// A line of a record. Each names the version it came from, so a fix is compared with what came
/// before it whichever file a line is in and whichever app wrote the line beside it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Line<T: Serialize> {
    event: &'static str,
    app_version: &'static str,
    #[serde(flatten)]
    fields: T,
}

/// One line for `event`, or none when its fields are no JSON.
pub fn line(event: &'static str, fields: impl Serialize) -> Option<String> {
    let line = Line {
        event,
        app_version: env!("CARGO_PKG_VERSION"),
        fields,
    };
    Some(serde_json::to_string(&line).ok()? + "\n")
}

/// Appends `lines` while no other app writes, or fails after [`LOCK_WAIT`]: an app that stopped while
/// it holds the log may never let it go. The log is opened anew each time, so its size counts
/// what the others wrote and a file they rotated away is left alone.
pub fn append(log: &Path, lock: &Path, limit: u64, lines: &str) -> io::Result<()> {
    let mut lock = fd_lock::RwLock::new(File::create(lock)?);
    let until = Instant::now() + LOCK_WAIT;
    let _held = loop {
        match lock.try_write() {
            Err(error) if error.kind() == io::ErrorKind::WouldBlock && Instant::now() < until => {
                std::thread::sleep(LOCK_RETRY);
            }
            held => break held?,
        }
    };
    BoundedLog::open(log.to_path_buf(), limit)?.write(lines)
}

#[cfg(test)]
#[path = "../tests/unit/record_lines.rs"]
mod tests;
