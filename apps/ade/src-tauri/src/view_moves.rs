//! The record of the conversation view's moves no reader made (ADE conversation scroll, "The record
//! of a move"). The interface judges each move; the shell appends it to a bounded log on this
//! computer. Every field is a number, a flag, or a name listed here, so no conversation text can
//! reach the file.
//!
//! The shell writes it, not the session host: a session host outlives the shells it serves and
//! refuses a message it does not know, while the shell and the interface always share a version.

use std::sync::Mutex;

use lervo_bounded_log::BoundedLog;
use lervo_session_transport::paths::Layout;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::State;

/// Bytes in the current file before it rotates; the log never holds more than twice this.
const LOG_FILE_BYTES: u64 = 256 * 1024;
/// Moves one call may bring. The interface holds no more than this between its calls.
const MOVES_AT_ONCE: usize = 64;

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

/// A line of the log: a move under its event name.
#[derive(Serialize)]
struct Line<'a> {
    event: &'static str,
    #[serde(flatten)]
    moved: &'a ViewMove,
}

/// The log, opened at the first move, so a view that never jumps writes nothing.
pub struct ViewMoveLog {
    layout: Option<Layout>,
    log: Mutex<Option<BoundedLog>>,
}

impl ViewMoveLog {
    pub fn new(layout: Option<Layout>) -> Self {
        Self {
            layout,
            log: Mutex::new(None),
        }
    }

    fn write(&self, moves: &[ViewMove], dropped: u32) -> Result<(), &'static str> {
        if moves.len() > MOVES_AT_ONCE {
            return Err(TOO_MANY);
        }
        let mut lines = String::new();
        if dropped > 0 {
            lines += &format!(
                "{}\n",
                json!({ "event": "view.moves_dropped", "count": dropped })
            );
        }
        for moved in moves {
            let line = Line {
                event: "view.moved",
                moved,
            };
            lines += &serde_json::to_string(&line).map_err(|_| UNWRITTEN)?;
            lines.push('\n');
        }
        let mut log = self.log.lock().map_err(|_| UNWRITTEN)?;
        if log.is_none() {
            let layout = self.layout.as_ref().ok_or(UNWRITTEN)?;
            let mut opened = BoundedLog::open(layout.view_moves.clone(), LOG_FILE_BYTES)
                .map_err(|_| UNWRITTEN)?;
            // Names the version whose moves follow, so a fix is compared with what came before it.
            let version =
                json!({ "event": "view.log_opened", "appVersion": env!("CARGO_PKG_VERSION") });
            opened
                .write(&format!("{version}\n"))
                .map_err(|_| UNWRITTEN)?;
            *log = Some(opened);
        }
        let written = log.as_mut().map(|log| log.write(&lines));
        if matches!(written, Some(Ok(()))) {
            return Ok(());
        }
        // The next call opens the file again.
        *log = None;
        Err(UNWRITTEN)
    }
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
    use lervo_session_transport::paths::Layout;
    use serde_json::{Value, json};

    use super::{MOVES_AT_ONCE, ViewMove, ViewMoveLog};

    fn moved() -> Value {
        json!({
            "atMs": 1_798_000_000_000_u64, "spanMs": 0, "frames": 1, "moved": -66, "largest": -66,
            "read": 0, "gapMs": 17, "live": true, "fromEndBefore": 0, "fromEndAfter": 0,
            "rowsBefore": 0, "rowsAfter": 2, "listChange": 66, "viewChange": 0, "input": "none",
            "inputAgoMs": 0, "openForMs": 4000, "unreadFrames": 0
        })
    }

    #[test]
    fn writes_each_move_after_the_version_and_the_dropped_count() -> Result<(), String> {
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
        assert_eq!(
            events,
            [
                "view.log_opened",
                "view.moved",
                "view.moves_dropped",
                "view.moved"
            ]
        );
        assert_eq!(lines[1]["largest"], -66);
        assert_eq!(lines[1]["input"], "none");
        assert_eq!(lines[2]["count"], 3);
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
