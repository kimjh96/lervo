//! The record of the conversation view's moves no reader made, and of each time "Jump to latest"
//! showed (ADE conversation scroll, "The record of a move"). The interface judges both; the shell appends them to a bounded log on this
//! computer. Every field is a number, a flag, or a name listed here, so no conversation text can
//! reach the file.
//!
//! The shell writes it, not the session host: a session host outlives the shells it serves and
//! refuses a message it does not know, while the shell and the interface always share a version.

use lervo_session_transport::paths::Layout;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::record_lines::{append, line};

/// Bytes in the current file before it rotates; the log never holds more than twice this.
const LOG_FILE_BYTES: u64 = 256 * 1024;
/// Entries one call may bring. The interface holds no more than this between its calls.
const ENTRIES_AT_ONCE: usize = 64;
/// The events of the log, as the specification's table names them.
const MOVED_EVENT: &str = "view.moved";
const JUMP_SHOWN_EVENT: &str = "view.jump_shown";
const DROPPED_EVENT: &str = "view.moves_dropped";

/// The entries could not be written; the interface counts them as dropped.
const UNWRITTEN: &str = "view_moves_unwritten";
/// A call brought more entries than one call may.
const TOO_MANY: &str = "view_moves_too_many";

/// What the reader last did before an entry.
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

/// One time "Jump to latest" showed, in the same units.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct JumpShown {
    at_ms: u64,
    shown_ms: u32,
    at_end_ms: u32,
    closed: bool,
    live: bool,
    up: bool,
    turned_up: bool,
    turned_down: bool,
    written: i32,
    read: i32,
    from_end: i32,
    farthest: i32,
    from_end_after: i32,
    rows_after: i32,
    list_change: i32,
    view_change: i32,
    input: Input,
    input_ago_ms: u32,
    open_for_ms: u32,
}

/// How many entries the interface had to drop since its last call.
#[derive(Serialize)]
struct Dropped {
    count: u32,
}

/// The log. A call that brings entries opens it, so a view with nothing to tell writes nothing.
pub struct ViewMoveLog {
    layout: Option<Layout>,
}

impl ViewMoveLog {
    pub fn new(layout: Option<Layout>) -> Self {
        Self { layout }
    }

    fn write(
        &self,
        moves: &[ViewMove],
        jumps: &[JumpShown],
        dropped: u32,
    ) -> Result<(), &'static str> {
        if moves.len() + jumps.len() > ENTRIES_AT_ONCE {
            return Err(TOO_MANY);
        }
        let mut lines = String::new();
        if dropped > 0 {
            lines += &line(DROPPED_EVENT, Dropped { count: dropped }).ok_or(UNWRITTEN)?;
        }
        for moved in moves {
            lines += &line(MOVED_EVENT, moved).ok_or(UNWRITTEN)?;
        }
        for shown in jumps {
            lines += &line(JUMP_SHOWN_EVENT, shown).ok_or(UNWRITTEN)?;
        }
        let layout = self.layout.as_ref().ok_or(UNWRITTEN)?;
        append(
            &layout.view_moves,
            &layout.view_moves_lock,
            LOG_FILE_BYTES,
            &lines,
        )
        .map_err(|_| UNWRITTEN)
    }
}

/// Appends `moves` and `jumps` to the log, after how many entries the interface had to drop since its last call.
#[tauri::command(async)]
pub fn record_view_moves(
    log: State<'_, ViewMoveLog>,
    moves: Vec<ViewMove>,
    jumps: Vec<JumpShown>,
    dropped: u32,
) -> Result<(), String> {
    log.write(&moves, &jumps, dropped).map_err(str::to_owned)
}

#[cfg(test)]
#[path = "../tests/unit/view_moves.rs"]
mod tests;
