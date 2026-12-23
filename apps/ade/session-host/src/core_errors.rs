//! The resident core's standard error, kept in a log of its own in the host state directory
//! (session-host protocol, "Privacy and failure"), so a core that ends says why. The text is the
//! core's own and may name file paths, so it stays in this owner-only file: no message carries
//! it, and no interface shows it. A writer thread owns the file, so the core link never waits on
//! the disk, and a full queue drops the chunk.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc;
use std::time::{SystemTime, UNIX_EPOCH};

use lervo_session_core::ports::CoreErrors;

use lervo_bounded_log::BoundedLog;

/// Bytes in the current log file before it rotates. The log keeps the current file and the one
/// before it, so it never holds more than twice this: 8 MiB on disk. Right after a rotation it
/// holds the least, one whole file, which is more than a day at the measured peak (`PEAK_HOUR_BYTES`).
const LOG_FILE_BYTES: u64 = 4 * 1024 * 1024;
/// The most the resident core wrote to standard error in one hour, measured on the owner's host on
/// 2026-12-18 between 07:00Z and 11:00Z (49 to 164 KB an hour, about 2.2 MB a day on average). Its
/// lines are the core's work-call tracing, such as `work_call_held` and `work_turn_late`.
const PEAK_HOUR_BYTES: u64 = 163_950;
// Fewest bytes the log holds once it has rotated is the file before, which filled to the bound:
// the build fails if that no longer keeps a day at the measured peak.
const _: () = assert!(LOG_FILE_BYTES >= 24 * PEAK_HOUR_BYTES);
/// Chunks waiting for the writer; more are dropped rather than delay the core link.
const QUEUE: usize = 64;

/// Where the core link sends each resident process's standard error: the log at `path`, which
/// rotates at `LOG_FILE_BYTES`. The bound is this module's, so the host cannot pass another one.
pub(crate) fn into_log(path: PathBuf) -> CoreErrors {
    rotating_at(path, LOG_FILE_BYTES)
}

/// The log at `path`, rotating at `limit` bytes. A log that cannot open keeps nothing, because the
/// host must serve whether or not it can write it.
fn rotating_at(path: PathBuf, limit: u64) -> CoreErrors {
    let (sender, receiver) = mpsc::sync_channel::<String>(QUEUE);
    let writer = BoundedLog::open(path, limit).ok().and_then(|mut writer| {
        std::thread::Builder::new()
            .name("lervo-core-errors".to_owned())
            .spawn(move || {
                while let Ok(entry) = receiver.recv() {
                    let _ = writer.write(&entry);
                }
            })
            .ok()
    });
    Arc::new(move |generation, bytes| {
        if writer.is_some() {
            let _ = sender.try_send(entry(now_ms(), generation, bytes));
        }
    })
}

/// One chunk as the log keeps it: a line that says when it arrived and from which start of the
/// resident process, then the chunk, which ends with a line end.
fn entry(at_ms: u64, generation: u64, bytes: &[u8]) -> String {
    let mut entry = format!("# atMs={at_ms} generation={generation}\n");
    entry.push_str(&String::from_utf8_lossy(bytes));
    if !entry.ends_with('\n') {
        entry.push('\n');
    }
    entry
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
        })
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{entry, rotating_at};
    use lervo_bounded_log::{BoundedLog, rotated};

    /// The largest chunk the core link sends is 8 KiB; with its time line, every file stays within
    /// the bound, so the two together stay within twice it.
    #[test]
    fn largest_chunks_stay_within_twice_the_bound() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("core-stderr.log");
        let limit = 64 * 1024;
        let mut writer = BoundedLog::open(path.clone(), limit)?;
        let chunk = [b'x'; 8 * 1024];
        for generation in 1..=100_u64 {
            writer.write(&entry(u64::MAX, generation, &chunk))?;
            let current = std::fs::metadata(&path)?.len();
            let previous = std::fs::metadata(rotated(&path)).map_or(0, |file| file.len());
            assert!(
                current <= limit && previous <= limit,
                "{current} {previous}"
            );
            assert!(current + previous <= 2 * limit);
        }
        Ok(())
    }

    #[test]
    fn marks_each_chunk_with_its_time_and_process() {
        assert_eq!(
            entry(7, 3, b"core_link_message_invalid"),
            "# atMs=7 generation=3\ncore_link_message_invalid\n"
        );
        assert_eq!(entry(7, 3, b"a\nb\n"), "# atMs=7 generation=3\na\nb\n");
        // Bytes that are not text are kept as replacement characters, never dropped.
        assert!(entry(7, 3, &[0xff, b'\n']).ends_with("\u{fffd}\n"));
    }

    #[test]
    fn keeps_two_owner_only_files_within_the_bound() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("core-stderr.log");
        let errors = rotating_at(path.clone(), 400);
        let line = [b'x'; 99];
        for generation in 1..=12_u64 {
            errors(generation, &line);
            // The queue is short, so the writer gets each chunk before the next is sent.
            std::thread::sleep(Duration::from_millis(5));
        }
        // The writer thread owns the file, so the last entry lands shortly after.
        let mut current = String::new();
        for _ in 0..200 {
            current = std::fs::read_to_string(&path).unwrap_or_default();
            if current.contains("generation=12\n") {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let previous = std::fs::read_to_string(rotated(&path))?;
        assert!(current.contains("generation=12\n"), "{current}");
        assert!(current.len() <= 400 && previous.len() <= 400);
        assert!(!current.contains("generation=1\n") && !previous.contains("generation=1\n"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for file in [path.clone(), rotated(&path)] {
                assert_eq!(std::fs::metadata(file)?.permissions().mode() & 0o777, 0o600);
            }
        }
        Ok(())
    }
}
