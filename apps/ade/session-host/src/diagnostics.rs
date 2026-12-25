//! The session host's diagnostics log (ADE roadmap, "Session host diagnostics"): one JSON line per
//! event in the host state directory, so a connection that ended with an error or an accept that
//! failed leaves a trace. It records event names, counts, sizes, identifiers, and codes, never a
//! message body or terminal bytes (session-host protocol, "Privacy and failure"). A writer thread
//! owns the file, so recording never waits on the disk, and a full queue drops the entry.

use std::path::PathBuf;
use std::sync::mpsc::{self, SyncSender};
use std::time::{SystemTime, UNIX_EPOCH};

use lervo_bounded_log::BoundedLog;

/// Bytes in the current log file before it rotates. The log keeps the current file and the one
/// before it, so it never holds more than twice this.
pub const LOG_FILE_BYTES: u64 = 512 * 1024;
/// Entries waiting for the writer; more are dropped rather than delay the host.
const QUEUE: usize = 256;
/// Longest code or identifier the log keeps as written.
const MAX_CODE_CHARS: usize = 128;

/// What the log writes for a program whose name nobody knows.
const NO_NAME: &str = "unknown";

/// One value of an entry: a count or a size, a code or an identifier, or a program's name.
#[derive(Clone, Copy)]
pub enum Field<'a> {
    Number(u64),
    /// Written only when it looks like a code or an identifier; anything else is `redacted`.
    Code(&'a str),
    /// The file name of a program, never its folder. A character that no code has becomes `_`.
    Program(&'a str),
}

/// The handle every part of the host records through. A disabled log records nothing.
#[derive(Clone)]
pub struct Diagnostics {
    sender: Option<SyncSender<String>>,
}

impl Diagnostics {
    pub fn disabled() -> Self {
        Self { sender: None }
    }

    /// Starts the writer for the log at `path`. A log that cannot open is disabled, because the
    /// host must serve whether or not it can write diagnostics.
    pub fn open(path: PathBuf, limit: u64) -> Self {
        let Ok(mut writer) = BoundedLog::open(path, limit) else {
            return Self::disabled();
        };
        let (sender, receiver) = mpsc::sync_channel::<String>(QUEUE);
        let started = std::thread::Builder::new()
            .name("lervo-diagnostics".to_owned())
            .spawn(move || {
                while let Ok(line) = receiver.recv() {
                    let _ = writer.write(&line);
                }
            });
        match started {
            Ok(_) => Self {
                sender: Some(sender),
            },
            Err(_) => Self::disabled(),
        }
    }

    /// Records `event` with `fields`, now.
    pub fn record(&self, event: &str, fields: &[(&str, Field<'_>)]) {
        if let Some(sender) = &self.sender {
            let _ = sender.try_send(entry(now_ms(), event, fields));
        }
    }
}

/// Records one event at once, for a program that ends right after it.
pub(crate) fn record_now(path: PathBuf, event: &str, fields: &[(&str, Field<'_>)]) {
    if let Ok(mut writer) = BoundedLog::open(path, LOG_FILE_BYTES) {
        let _ = writer.write(&entry(now_ms(), event, fields));
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
        })
}

/// Whether `value` can be written as it is: letters, digits, and `_ . : / -`, at most 128.
fn is_code(value: &str) -> bool {
    !value.is_empty() && value.chars().count() <= MAX_CODE_CHARS && value.chars().all(in_code)
}

fn in_code(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '/' | '-')
}

/// The file name of `program` as a code.
fn program_code(program: &str) -> String {
    let name = program.rsplit('/').next().unwrap_or_default();
    let as_code = |c| if in_code(c) { c } else { '_' };
    let code: String = name.chars().take(MAX_CODE_CHARS).map(as_code).collect();
    if code.is_empty() {
        NO_NAME.to_owned()
    } else {
        code
    }
}

/// One JSON line for an entry.
pub(crate) fn entry(at_ms: u64, event: &str, fields: &[(&str, Field<'_>)]) -> String {
    let mut object = serde_json::Map::new();
    object.insert("atMs".to_owned(), serde_json::Value::from(at_ms));
    let event = if is_code(event) { event } else { "redacted" };
    object.insert("event".to_owned(), serde_json::Value::from(event));
    for (name, field) in fields {
        let value = match field {
            Field::Number(number) => serde_json::Value::from(*number),
            Field::Code(code) if is_code(code) => serde_json::Value::from(*code),
            Field::Code(_) => serde_json::Value::from("redacted"),
            Field::Program(program) => serde_json::Value::from(program_code(program)),
        };
        object.insert((*name).to_owned(), value);
    }
    let mut line = serde_json::Value::Object(object).to_string();
    line.push('\n');
    line
}

#[cfg(test)]
mod tests {
    use super::{Field, entry};

    #[test]
    fn writes_codes_and_numbers_and_redacts_anything_else() {
        let line = entry(
            7,
            "connection.ended",
            &[
                ("connection", Field::Number(3)),
                ("code", Field::Code("transport_io:BrokenPipe")),
                ("text", Field::Code("Fix the build, please")),
            ],
        );
        let value: serde_json::Value = serde_json::from_str(&line).unwrap_or_default();
        assert_eq!(value["atMs"], 7);
        assert_eq!(value["event"], "connection.ended");
        assert_eq!(value["connection"], 3);
        assert_eq!(value["code"], "transport_io:BrokenPipe");
        assert_eq!(value["text"], "redacted");
        assert!(line.ends_with('\n'));
    }

    #[test]
    fn writes_a_programs_file_name_as_a_code() {
        let named = |program| {
            let line = entry(
                7,
                "session.program_ended",
                &[("program", Field::Program(program))],
            );
            let value: serde_json::Value = serde_json::from_str(&line).unwrap_or_default();
            value["program"].as_str().unwrap_or_default().to_owned()
        };
        assert_eq!(named("python3.12"), "python3.12");
        assert_eq!(named("Test Runner (GPU)"), "Test_Runner__GPU_");
        assert_eq!(named("/Users/someone/bin/node"), "node");
        assert_eq!(named(""), "unknown");
    }
}
