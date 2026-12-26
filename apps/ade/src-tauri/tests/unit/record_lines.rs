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
