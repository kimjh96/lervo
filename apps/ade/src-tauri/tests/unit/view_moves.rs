use lervo_bounded_log::rotated;
use lervo_session_transport::paths::Layout;
use serde_json::{Value, json};

use super::{ENTRIES_AT_ONCE, JumpShown, LOG_FILE_BYTES, ViewMove, ViewMoveLog};

/// Full calls enough to rotate the log more than once.
const CALLS: usize = 40;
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

fn jump_shown() -> Value {
    json!({
        "atMs": 1_798_000_000_000_u64, "shownMs": 180, "atEndMs": 120, "closed": false,
        "live": true, "up": false, "turnedUp": false, "turnedDown": false, "written": 0,
        "read": 0, "fromEnd": 66, "farthest": 66, "fromEndAfter": 0, "rowsAfter": 1, "listChange": 66, "viewChange": 0,
        "input": "none", "inputAgoMs": 0, "openForMs": 4000
    })
}

fn jump() -> Result<JumpShown, String> {
    serde_json::from_value(jump_shown()).map_err(|error| error.to_string())
}

#[test]
fn writes_each_showing_of_the_jump_with_its_own_event() -> Result<(), String> {
    let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
    let layout = Layout::at(directory.path());
    ViewMoveLog::new(Some(layout.clone())).write(&[], &[jump()?], 0)?;
    let written = std::fs::read_to_string(&layout.view_moves).map_err(|error| error.to_string())?;
    let line: Value = serde_json::from_str(&written).map_err(|error| error.to_string())?;
    let mut expected = jump_shown();
    expected["event"] = json!("view.jump_shown");
    expected["appVersion"] = json!(env!("CARGO_PKG_VERSION"));
    assert_eq!(line, expected);
    let mut with_text = jump_shown();
    with_text["text"] = json!("Fix the build");
    assert!(serde_json::from_value::<JumpShown>(with_text).is_err());
    Ok(())
}

#[test]
fn writes_each_move_under_its_version_after_the_dropped_count() -> Result<(), String> {
    let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
    let layout = Layout::at(directory.path());
    let log = ViewMoveLog::new(Some(layout.clone()));
    let one: ViewMove = serde_json::from_value(moved()).map_err(|error| error.to_string())?;
    log.write(std::slice::from_ref(&one), &[], 0)?;
    log.write(&[one], &[], 3)?;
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

/// Apps at once stay whole only while every one of them takes the same lock.
#[test]
fn takes_no_move_while_another_app_holds_the_shared_lock() -> Result<(), String> {
    let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
    let layout = Layout::at(directory.path());
    let log = ViewMoveLog::new(Some(layout.clone()));
    let one: ViewMove = serde_json::from_value(moved()).map_err(|error| error.to_string())?;
    let file = std::fs::File::create(&layout.view_moves_lock).map_err(|error| error.to_string())?;
    let mut lock = fd_lock::RwLock::new(file);
    let held = lock.write().map_err(|error| error.to_string())?;
    assert_eq!(
        log.write(std::slice::from_ref(&one), &[], 0),
        Err("view_moves_unwritten")
    );
    assert!(!layout.view_moves.exists());
    drop(held);
    log.write(&[one], &[], 1)
        .map_err(|error| format!("after the lock was let go: {error}"))
}

/// A full call whose moves all carry `call` as their time.
fn full_call(call: usize) -> Result<Vec<ViewMove>, String> {
    let mut one = moved();
    one["atMs"] = json!(FIRST_CALL + call);
    let one: ViewMove = serde_json::from_value(one).map_err(|error| error.to_string())?;
    Ok(vec![one; ENTRIES_AT_ONCE])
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
    let call_bytes = (lines[0].len() + 1) * ENTRIES_AT_ONCE;
    assert!(
        previous.len() + call_bytes > limit,
        "rotated at {}",
        previous.len()
    );
    lines
        .chunks(ENTRIES_AT_ONCE)
        .map(|call| {
            assert!(call.len() == ENTRIES_AT_ONCE && call.iter().all(|line| line == &call[0]));
            let line: Value = serde_json::from_str(call[0]).map_err(|error| error.to_string())?;
            assert_eq!(line["appVersion"], env!("CARGO_PKG_VERSION"));
            let at: usize =
                serde_json::from_value(line["atMs"].clone()).map_err(|error| error.to_string())?;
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
        apps[call % apps.len()].write(&full_call(call)?, &[], 0)?;
    }
    let kept = kept_calls(&layout)?;
    assert_eq!(kept, (CALLS - kept.len()..CALLS).collect::<Vec<_>>());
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
        log.write(&vec![one.clone(); ENTRIES_AT_ONCE], &[jump()?], 0),
        Err("view_moves_too_many")
    );
    assert_eq!(log.write(&[one], &[], 0), Err("view_moves_unwritten"));
    Ok(())
}
