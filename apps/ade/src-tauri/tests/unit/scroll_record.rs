use lervo_session_transport::paths::Layout;
use serde_json::{Value, json};

use super::{LIMITS, PageScroll, ScrollRecord};

fn scroll(wheels: usize) -> Value {
    let wheel = json!({ "atMs": 1.5, "ageMs": 2.0, "delta": -12.0 });
    json!({
        "startedAtMs": 1_798_000_000_000.0_f64,
        "wheels": vec![wheel; wheels],
        "frames": [{
            "atMs": 16.0, "paintMs": 3.0, "drawMs": 2.0, "top": 40.5, "written": 0.0, "list": 9000.0,
            "rowsBefore": 0, "rowsAfter": 0, "mounted": 1
        }],
        "uncounted": 0
    })
}

#[test]
fn keeps_what_the_page_tells_under_its_version() -> Result<(), String> {
    let directory = tempfile::tempdir().map_err(|error| error.to_string())?;
    let layout = Layout::at(directory.path());
    let one: PageScroll = serde_json::from_value(scroll(1)).map_err(|e| e.to_string())?;
    ScrollRecord::new(Some(layout.clone())).page(&one)?;
    let text = std::fs::read_to_string(layout.scrolls).map_err(|error| error.to_string())?;
    let line: Value = serde_json::from_str(&text).map_err(|error| error.to_string())?;
    assert_eq!(line["event"], "scroll.page");
    assert_eq!(line["appVersion"], env!("CARGO_PKG_VERSION"));
    assert_eq!(line["frames"][0]["top"], 40.5);
    assert_eq!(line["frames"][0]["drawMs"], 2.0);
    Ok(())
}

#[test]
fn tells_the_page_its_limits_by_the_names_the_page_reads() -> Result<(), String> {
    let told = serde_json::to_value(LIMITS).map_err(|error| error.to_string())?;
    assert_eq!(
        told,
        json!({ "restMs": LIMITS.rest_ms, "most": LIMITS.most })
    );
    Ok(())
}

#[test]
fn takes_no_text_and_no_more_than_one_call_may_bring() -> Result<(), String> {
    let mut with_text = scroll(1);
    with_text["frames"][0]["text"] = json!("Fix the build");
    assert!(serde_json::from_value::<PageScroll>(with_text).is_err());
    let many: PageScroll =
        serde_json::from_value(scroll(LIMITS.most + 1)).map_err(|e| e.to_string())?;
    assert_eq!(ScrollRecord::new(None).page(&many), Err("scroll_too_many"));
    let one: PageScroll = serde_json::from_value(scroll(1)).map_err(|e| e.to_string())?;
    assert_eq!(ScrollRecord::new(None).page(&one), Err("scroll_unwritten"));
    Ok(())
}
