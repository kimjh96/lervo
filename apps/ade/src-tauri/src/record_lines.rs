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
mod tests {
    use std::fs::File;
    use std::io::ErrorKind;
    use std::sync::Barrier;
    use std::time::Instant;

    use lervo_bounded_log::rotated;

    use super::{LOCK_WAIT, append};

    /// Lines one call brings.
    const LINES: usize = 64;
    /// Bytes of a line [`call_of`] makes.
    const LINE_BYTES: usize = 128;
    /// Calls the current file holds before it rotates, so each three that meet rotate it often.
    const CALLS: usize = 4;
    const LIMIT: usize = CALLS * LINES * LINE_BYTES;
    /// Times three apps write at once, enough to meet at many rotations.
    const MEETINGS: usize = 100;

    #[test]
    fn a_write_gives_up_on_a_log_another_app_keeps() -> Result<(), String> {
        let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
        let log = directory.path().join("record.log");
        let kept = directory.path().join("record.lock");
        let file = File::create(&kept).map_err(|error| error.to_string())?;
        let mut lock = fd_lock::RwLock::new(file);
        let held = lock.write().map_err(|error| error.to_string())?;
        let began = Instant::now();
        let given_up = append(&log, &kept, 1024, "{}\n").map_err(|error| error.kind());
        assert_eq!(given_up, Err(ErrorKind::WouldBlock));
        assert!(began.elapsed() >= LOCK_WAIT && began.elapsed() < LOCK_WAIT * 4);
        assert!(!log.exists());
        drop(held);
        append(&log, &kept, 1024, "{}\n").map_err(|error| error.to_string())
    }

    /// The lines of one call by `app`, all alike, so a line of another shows.
    fn call_of(app: usize) -> String {
        format!("{app:0width$}\n", width = LINE_BYTES - 1).repeat(LINES)
    }

    #[test]
    fn apps_that_write_at_once_keep_each_call_whole() -> Result<(), String> {
        let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
        let log = directory.path().join("record.log");
        let kept = directory.path().join("record.lock");
        let write = |app| append(&log, &kept, LIMIT as u64, &call_of(app));
        // Both files exist before the apps meet, however many of their calls give up.
        (0..=CALLS).try_for_each(|_| write(0).map_err(|error| error.to_string()))?;
        // The log is read after each meeting: a rotation gone wrong is gone with the next one.
        for _ in 0..MEETINGS {
            let together = Barrier::new(3);
            std::thread::scope(|scope| {
                let apps = [0, 1, 2].map(|app| {
                    let (together, write) = (&together, &write);
                    scope.spawn(move || {
                        together.wait();
                        let began = Instant::now();
                        match write(app) {
                            // On a busy computer the others may hold the log for the whole wait.
                            Err(_) if began.elapsed() >= LOCK_WAIT => Ok(()),
                            written => written.map_err(|error| error.to_string()),
                        }
                    })
                });
                apps.into_iter()
                    .try_for_each(|app| app.join().map_err(|_| "an app panicked")?)
            })?;
            let read = |path| std::fs::read_to_string(path).map_err(|error| error.to_string());
            let (previous, current) = (read(rotated(&log))?, read(log.clone())?);
            // It rotated once, when it was full.
            assert_eq!(previous.len(), LIMIT);
            assert!(current.len() <= LIMIT);
            let lines: Vec<&str> = previous.lines().chain(current.lines()).collect();
            for call in lines.chunks(LINES) {
                assert!(call.len() == LINES && call.iter().all(|line| line == &call[0]));
            }
        }
        Ok(())
    }
}
