use lervo_session_transport::paths::Layout;
use serde_json::{Value, json};

use super::{LINES_AT_ONCE, LateLine, LateLineLog, LinesCounted};

fn late() -> Value {
    json!({
        "atMs": 1_798_000_000_000_u64, "lateMs": 420, "arrived": true, "own": false,
        "waitedMs": 5200, "went": "end"
    })
}

fn read_line(value: Value) -> Result<LateLine, String> {
    serde_json::from_value(value).map_err(|error| error.to_string())
}

#[test]
fn writes_what_is_missing_then_each_late_line_then_the_count() -> Result<(), String> {
    let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
    let layout = Layout::at(directory.path());
    let mut untold = late();
    untold["lateMs"] = Value::Null;
    let counted: LinesCounted =
        serde_json::from_value(json!({ "atMs": 1_798_000_000_500_u64, "arrived": 98, "read": 2 }))
            .map_err(|error| error.to_string())?;
    LateLineLog::new(Some(layout.clone())).write(
        &[read_line(late())?, read_line(untold)?],
        Some(&counted),
        3,
    )?;
    let written = std::fs::read_to_string(&layout.late_lines).map_err(|error| error.to_string())?;
    let lines: Vec<Value> = written
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect();
    let events: Vec<&Value> = lines.iter().map(|line| &line["event"]).collect();
    assert_eq!(
        events,
        [
            "view.lines_dropped",
            "view.line_late",
            "view.line_late",
            "view.lines_counted"
        ]
    );
    assert_eq!(lines[0]["count"], 3);
    let mut expected = late();
    expected["event"] = json!("view.line_late");
    expected["appVersion"] = json!(env!("CARGO_PKG_VERSION"));
    assert_eq!(lines[1], expected);
    assert_eq!(lines[2]["lateMs"], Value::Null);
    assert_eq!(lines[3]["arrived"], 98);
    Ok(())
}

#[test]
fn takes_every_way_in_the_interface_tells() {
    for went in ["above", "below", "end", "jump", "unseen", "parted", "gone"] {
        let mut line = late();
        line["went"] = json!(went);
        assert!(read_line(line).is_ok(), "{went}");
    }
}

#[test]
fn refuses_words_and_any_way_in_it_does_not_know() {
    for (field, value) in [("text", json!("hello")), ("went", json!("hello"))] {
        let mut line = late();
        line[field] = value;
        assert!(read_line(line).is_err(), "{field}");
    }
}

/// Apps at once stay whole only while every one of them takes the same lock.
#[test]
fn takes_no_line_while_another_app_holds_the_shared_lock() -> Result<(), String> {
    let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
    let layout = Layout::at(directory.path());
    let log = LateLineLog::new(Some(layout.clone()));
    let one = [read_line(late())?];
    let file = std::fs::File::create(&layout.late_lines_lock).map_err(|error| error.to_string())?;
    let mut lock = fd_lock::RwLock::new(file);
    let held = lock.write().map_err(|error| error.to_string())?;
    assert_eq!(log.write(&one, None, 0), Err("late_lines_unwritten"));
    assert!(!layout.late_lines.exists());
    drop(held);
    log.write(&one, None, 1)
        .map_err(|error| format!("after the lock was let go: {error}"))
}

#[test]
fn refuses_more_lines_than_one_call_may_bring() -> Result<(), String> {
    let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
    let log = LateLineLog::new(Some(Layout::at(directory.path())));
    let lines = vec![read_line(late())?; LINES_AT_ONCE + 1];
    assert_eq!(log.write(&lines, None, 0), Err("late_lines_too_many"));
    Ok(())
}
