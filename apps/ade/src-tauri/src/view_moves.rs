//! The record of the conversation view's moves no reader made (ADE conversation scroll, "The record
//! of a move"). The interface judges each move; the shell appends it to a bounded log on this
//! computer. Every field is a number, a flag, or a name listed here, so no conversation text can
//! reach the file.
//!
//! The shell writes it, not the session host: a session host outlives the shells it serves and
//! refuses a message it does not know, while the shell and the interface always share a version.

use std::fs::File;
use std::io;
use std::time::{Duration, Instant};

use lervo_bounded_log::BoundedLog;
use lervo_session_transport::paths::Layout;
use serde::{Deserialize, Serialize};
use tauri::State;

/// Bytes in the current file before it rotates; the log never holds more than twice this.
const LOG_FILE_BYTES: u64 = 256 * 1024;
/// Moves one call may bring. The interface holds no more than this between its calls.
const MOVES_AT_ONCE: usize = 64;
/// How long a write waits for the app that holds the log. The interface calls at most once a second,
/// so no call waits behind another.
const LOCK_WAIT: Duration = Duration::from_millis(500);
/// How long a write that waits leaves between two tries.
const LOCK_RETRY: Duration = Duration::from_millis(10);

/// The moves could not be written; the interface counts them as dropped.
const UNWRITTEN: &str = "view_moves_unwritten";
/// A call brought more moves than one call may.
const TOO_MANY: &str = "view_moves_too_many";

/// What the reader last did before a move.
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Input {
    None,
    Wheel,
    Key,
    Pointer,
}

/// One move, in whole pixels and milliseconds; the specification says what each field means.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ViewMove {
    at_ms: u64,
    span_ms: u32,
    frames: u32,
    moved: i32,
    largest: i32,
    read: i32,
    gap_ms: u32,
    live: bool,
    from_end_before: i32,
    from_end_after: i32,
    rows_before: i32,
    rows_after: i32,
    list_change: i32,
    view_change: i32,
    input: Input,
    input_ago_ms: u32,
    open_for_ms: u32,
    unread_frames: u32,
}

/// A line of the log. Each names the version it came from, so a fix is compared with what came before
/// it whichever file a line is in and whichever app wrote the line beside it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Line<T: Serialize> {
    event: &'static str,
    app_version: &'static str,
    #[serde(flatten)]
    fields: T,
}

/// How many moves the interface had to drop since its last call.
#[derive(Serialize)]
struct Dropped {
    count: u32,
}

/// The log. A call that brings moves opens it, so a view that never jumps writes nothing.
pub struct ViewMoveLog {
    layout: Option<Layout>,
}

impl ViewMoveLog {
    pub fn new(layout: Option<Layout>) -> Self {
        Self { layout }
    }

    fn write(&self, moves: &[ViewMove], dropped: u32) -> Result<(), &'static str> {
        if moves.len() > MOVES_AT_ONCE {
            return Err(TOO_MANY);
        }
        let mut lines = String::new();
        if dropped > 0 {
            lines += &line("view.moves_dropped", Dropped { count: dropped })?;
        }
        for moved in moves {
            lines += &line("view.moved", moved)?;
        }
        let layout = self.layout.as_ref().ok_or(UNWRITTEN)?;
        append(layout, &lines).map_err(|_| UNWRITTEN)
    }
}

fn line(event: &'static str, fields: impl Serialize) -> Result<String, &'static str> {
    let line = Line {
        event,
        app_version: env!("CARGO_PKG_VERSION"),
        fields,
    };
    let text = serde_json::to_string(&line).map_err(|_| UNWRITTEN)?;
    Ok(text + "\n")
}

/// Appends `lines` while no other app writes, or fails after [`LOCK_WAIT`]: an app that stopped while
/// it holds the log may never let it go. The log is opened anew each time, so its size counts
/// what the others wrote and a file they rotated away is left alone.
fn append(layout: &Layout, lines: &str) -> io::Result<()> {
    let mut lock = fd_lock::RwLock::new(File::create(&layout.view_moves_lock)?);
    let until = Instant::now() + LOCK_WAIT;
    let _held = loop {
        match lock.try_write() {
            Err(error) if error.kind() == io::ErrorKind::WouldBlock && Instant::now() < until => {
                std::thread::sleep(LOCK_RETRY);
            }
            held => break held?,
        }
    };
    BoundedLog::open(layout.view_moves.clone(), LOG_FILE_BYTES)?.write(lines)
}

/// Appends `moves` to the log, after how many moves the interface had to drop since its last call.
#[tauri::command(async)]
pub fn record_view_moves(
    log: State<'_, ViewMoveLog>,
    moves: Vec<ViewMove>,
    dropped: u32,
) -> Result<(), String> {
    log.write(&moves, dropped).map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use std::fs::File;
    use std::sync::Barrier;
    use std::time::Instant;

    use lervo_bounded_log::rotated;
    use lervo_session_transport::paths::Layout;
    use serde_json::{Value, json};

    use super::{LOCK_WAIT, LOG_FILE_BYTES, MOVES_AT_ONCE, ViewMove, ViewMoveLog};

    /// Full calls enough to rotate the log more than once.
    const CALLS: usize = 40;
    /// Times three apps write at once, enough to meet at many rotations.
    const MEETINGS: usize = 100;
    /// The time the first call carries, as long as any that follows.
    const FIRST_CALL: usize = 1_798_000_000_000;

    fn moved() -> Value {
        json!({
            "atMs": 1_798_000_000_000_u64, "spanMs": 0, "frames": 1, "moved": -66, "largest": -66,
            "read": 0, "gapMs": 17, "live": true, "fromEndBefore": 0, "fromEndAfter": 0,
            "rowsBefore": 0, "rowsAfter": 2, "listChange": 66, "viewChange": 0, "input": "none",
            "inputAgoMs": 0, "openForMs": 4000, "unreadFrames": 0
        })
    }

    #[test]
    fn writes_each_move_under_its_version_after_the_dropped_count() -> Result<(), String> {
        let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
        let layout = Layout::at(directory.path());
        let log = ViewMoveLog::new(Some(layout.clone()));
        let one: ViewMove = serde_json::from_value(moved()).map_err(|error| error.to_string())?;
        log.write(std::slice::from_ref(&one), 0)?;
        log.write(&[one], 3)?;
        let lines: Vec<Value> = std::fs::read_to_string(&layout.view_moves)
            .map_err(|error| error.to_string())?
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect();
        let events: Vec<&Value> = lines.iter().map(|line| &line["event"]).collect();
        assert_eq!(events, ["view.moved", "view.moves_dropped", "view.moved"]);
        assert_eq!(lines[0]["largest"], -66);
        assert_eq!(lines[0]["input"], "none");
        assert_eq!(lines[1]["count"], 3);
        for line in lines {
            assert_eq!(line["appVersion"], env!("CARGO_PKG_VERSION"));
        }
        Ok(())
    }

    #[test]
    fn a_write_gives_up_on_a_log_another_app_keeps() -> Result<(), String> {
        let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
        let layout = Layout::at(directory.path());
        let log = ViewMoveLog::new(Some(layout.clone()));
        let one: ViewMove = serde_json::from_value(moved()).map_err(|error| error.to_string())?;
        let file = File::create(&layout.view_moves_lock).map_err(|error| error.to_string())?;
        let mut lock = fd_lock::RwLock::new(file);
        let held = lock.write().map_err(|error| error.to_string())?;
        let began = Instant::now();
        assert_eq!(
            log.write(std::slice::from_ref(&one), 0),
            Err("view_moves_unwritten")
        );
        assert!(began.elapsed() >= LOCK_WAIT && began.elapsed() < LOCK_WAIT * 4);
        assert!(!layout.view_moves.exists());
        drop(held);
        log.write(&[one], 1)?;
        Ok(())
    }

    /// A full call whose moves all carry `call` as their time.
    fn full_call(call: usize) -> Result<Vec<ViewMove>, String> {
        let mut one = moved();
        one["atMs"] = json!(FIRST_CALL + call);
        let one: ViewMove = serde_json::from_value(one).map_err(|error| error.to_string())?;
        Ok(vec![one; MOVES_AT_ONCE])
    }

    /// The calls a log of full calls kept, oldest first. Each is whole and under its version, and
    /// the file before the current one was full: it rotated once, and within the bound.
    fn kept_calls(layout: &Layout) -> Result<Vec<usize>, String> {
        let read = |path| std::fs::read_to_string(path).map_err(|error| error.to_string());
        let (previous, current) = (
            read(rotated(&layout.view_moves))?,
            read(layout.view_moves.clone())?,
        );
        let limit = usize::try_from(LOG_FILE_BYTES).map_err(|error| error.to_string())?;
        assert!(previous.len() <= limit && current.len() <= limit);
        let lines: Vec<&str> = previous.lines().chain(current.lines()).collect();
        let call_bytes = (lines[0].len() + 1) * MOVES_AT_ONCE;
        assert!(
            previous.len() + call_bytes > limit,
            "rotated at {}",
            previous.len()
        );
        lines
            .chunks(MOVES_AT_ONCE)
            .map(|call| {
                assert!(call.len() == MOVES_AT_ONCE && call.iter().all(|line| line == &call[0]));
                let line: Value =
                    serde_json::from_str(call[0]).map_err(|error| error.to_string())?;
                assert_eq!(line["appVersion"], env!("CARGO_PKG_VERSION"));
                let at: usize = serde_json::from_value(line["atMs"].clone())
                    .map_err(|error| error.to_string())?;
                Ok(at - FIRST_CALL)
            })
            .collect()
    }

    #[test]
    fn apps_that_share_a_state_directory_share_one_bound() -> Result<(), String> {
        let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
        let layout = Layout::at(directory.path());
        let apps = [(); 3].map(|()| ViewMoveLog::new(Some(layout.clone())));
        // In turn, no app holds the log while another writes, so every call goes in.
        for call in 0..CALLS {
            apps[call % apps.len()].write(&full_call(call)?, 0)?;
        }
        let kept = kept_calls(&layout)?;
        assert_eq!(kept, (CALLS - kept.len()..CALLS).collect::<Vec<_>>());
        Ok(())
    }

    #[test]
    fn apps_that_write_at_once_keep_each_call_whole() -> Result<(), String> {
        let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
        let layout = Layout::at(directory.path());
        // Both files exist before the apps meet, however many of their calls give up.
        let app = ViewMoveLog::new(Some(layout.clone()));
        (0..CALLS).try_for_each(|call| app.write(&full_call(call)?, 0).map_err(str::to_owned))?;
        let moves = full_call(0)?;
        // The log is read after each meeting: a rotation gone wrong is gone with the next one.
        for _ in 0..MEETINGS {
            let together = Barrier::new(3);
            std::thread::scope(|scope| {
                let apps = [(); 3].map(|()| {
                    scope.spawn(|| {
                        let app = ViewMoveLog::new(Some(layout.clone()));
                        together.wait();
                        let began = Instant::now();
                        match app.write(&moves, 0) {
                            // On a busy computer the others may hold the log for the whole wait.
                            Err(_) if began.elapsed() >= LOCK_WAIT => Ok(()),
                            written => written,
                        }
                    })
                });
                apps.into_iter()
                    .try_for_each(|app| app.join().map_err(|_| "an app panicked")?)
            })?;
            kept_calls(&layout)?;
        }
        Ok(())
    }

    #[test]
    fn takes_no_text_and_no_more_than_one_call_may_bring() -> Result<(), String> {
        let mut with_text = moved();
        with_text["text"] = json!("Fix the build");
        assert!(serde_json::from_value::<ViewMove>(with_text).is_err());
        let mut other_input = moved();
        other_input["input"] = json!("Fix the build");
        assert!(serde_json::from_value::<ViewMove>(other_input).is_err());

        let one: ViewMove = serde_json::from_value(moved()).map_err(|error| error.to_string())?;
        let log = ViewMoveLog::new(None);
        assert_eq!(
            log.write(&vec![one.clone(); MOVES_AT_ONCE + 1], 0),
            Err("view_moves_too_many")
        );
        assert_eq!(log.write(&[one], 0), Err("view_moves_unwritten"));
        Ok(())
    }
}
