//! The record of late lines (Lervo ADE rooms, "The record of late lines"): each line that went in
//! between lines a conversation already showed, and how many lines came in all. The interface
//! judges them; the shell appends them to a bounded log on this computer. Every field is a number,
//! a flag, or a name listed here, so no conversation text can reach the file.

use lervo_session_transport::paths::Layout;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::record_lines::{append, line};

/// Bytes in the current file before it rotates; the log never holds more than twice this. A line
/// takes about 170 bytes, so one file holds about 1,500 late lines or counts.
const LOG_FILE_BYTES: u64 = 256 * 1024;
/// Late lines one call may bring. The interface brings no more.
const LINES_AT_ONCE: usize = 64;
/// The events of the log, as the specification's table names them.
const LATE_EVENT: &str = "view.line_late";
const COUNTED_EVENT: &str = "view.lines_counted";
const DROPPED_EVENT: &str = "view.lines_dropped";

/// The lines could not be written; the interface counts them again with the next.
const UNWRITTEN: &str = "late_lines_unwritten";
/// A call brought more lines than one call may.
const TOO_MANY: &str = "late_lines_too_many";

/// Where a late line's place was as it went in, that a row beside it left and let it in, or that it
/// left the list before that.
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Went {
    Above,
    Below,
    End,
    Jump,
    Unseen,
    Parted,
    Gone,
}

/// One late line; the specification says what each field means.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LateLine {
    at_ms: u64,
    late_ms: Option<u64>,
    arrived: bool,
    own: bool,
    waited_ms: u64,
    went: Went,
}

/// How many lines came since the last count.
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LinesCounted {
    at_ms: u64,
    arrived: u32,
    read: u32,
}

/// How many late lines the log is missing since the last call.
#[derive(Serialize)]
struct Dropped {
    count: u32,
}

/// The log. Only a call that brings lines opens it.
pub struct LateLineLog {
    layout: Option<Layout>,
}

impl LateLineLog {
    pub fn new(layout: Option<Layout>) -> Self {
        Self { layout }
    }

    fn write(
        &self,
        late: &[LateLine],
        counted: Option<&LinesCounted>,
        dropped: u32,
    ) -> Result<(), &'static str> {
        if late.len() > LINES_AT_ONCE {
            return Err(TOO_MANY);
        }
        let mut lines = String::new();
        if dropped > 0 {
            lines += &line(DROPPED_EVENT, Dropped { count: dropped }).ok_or(UNWRITTEN)?;
        }
        for came in late {
            lines += &line(LATE_EVENT, came).ok_or(UNWRITTEN)?;
        }
        if let Some(counted) = counted {
            lines += &line(COUNTED_EVENT, counted).ok_or(UNWRITTEN)?;
        }
        let layout = self.layout.as_ref().ok_or(UNWRITTEN)?;
        append(
            &layout.late_lines,
            &layout.late_lines_lock,
            LOG_FILE_BYTES,
            &lines,
        )
        .map_err(|_| UNWRITTEN)
    }
}

/// Appends `late` and `counted` to the log, after how many late lines it is missing.
#[tauri::command(async)]
pub fn record_late_lines(
    log: State<'_, LateLineLog>,
    late: Vec<LateLine>,
    counted: Option<LinesCounted>,
    dropped: u32,
) -> Result<(), String> {
    log.write(&late, counted.as_ref(), dropped)
        .map_err(str::to_owned)
}

#[cfg(test)]
#[path = "../tests/unit/late_lines.rs"]
mod tests;
