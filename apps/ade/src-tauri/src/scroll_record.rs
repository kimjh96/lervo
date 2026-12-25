//! The record of each scroll (ADE conversation scroll, "The record of a scroll"): what the display
//! showed, which the shell reads itself, and what the page did meanwhile, which the interface tells.
//! Both hold numbers alone, so no conversation text can reach the file.

use lervo_session_transport::paths::Layout;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::record_lines::{append, line};

/// Bytes in the current file before it rotates; a scroll of two seconds takes about 20 KiB.
const LOG_FILE_BYTES: u64 = 4 * 1024 * 1024;
/// When a scroll is over and how much of it is kept, for both records of it: the shell hands these
/// to its own and answers the page with them, so that both hold the same flicks.
const LIMITS: ScrollLimits = ScrollLimits {
    // The last frames of a flick are drawn by then.
    rest_ms: 400.0,
    // About 17 s at 120 Hz.
    most: 2048,
};

/// The scroll could not be written.
const UNWRITTEN: &str = "scroll_unwritten";
/// A call brought more than one call may.
const TOO_MANY: &str = "scroll_too_many";

/// What ends a scroll and bounds its record.
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrollLimits {
    /// How long after its last wheel event a scroll is over.
    rest_ms: f64,
    /// The most frames, and the most wheel events, one scroll holds.
    most: usize,
}

/// One wheel event as the page took it.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PageWheel {
    at_ms: f64,
    age_ms: f64,
    delta: f64,
}

/// One frame the page painted.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PageFrame {
    at_ms: f64,
    paint_ms: f64,
    top: f64,
    written: f64,
    list: f64,
    rows_before: i32,
    rows_after: i32,
    mounted: u32,
}

/// What the page did during a scroll.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PageScroll {
    started_at_ms: f64,
    wheels: Vec<PageWheel>,
    frames: Vec<PageFrame>,
    uncounted: u32,
}

/// Where the record is kept, when this user has a place for it.
#[derive(Clone)]
pub struct ScrollRecord {
    layout: Option<Layout>,
}

impl ScrollRecord {
    pub fn new(layout: Option<Layout>) -> Self {
        Self { layout }
    }

    fn write(&self, event: &'static str, fields: impl Serialize) -> Result<(), &'static str> {
        let layout = self.layout.as_ref().ok_or(UNWRITTEN)?;
        let line = line(event, fields).ok_or(UNWRITTEN)?;
        append(&layout.scrolls, &layout.scrolls_lock, LOG_FILE_BYTES, &line).map_err(|_| UNWRITTEN)
    }

    /// Keeps what the page did during a scroll.
    fn page(&self, scroll: &PageScroll) -> Result<(), &'static str> {
        if scroll.wheels.len().max(scroll.frames.len()) > LIMITS.most {
            return Err(TOO_MANY);
        }
        self.write("scroll.page", scroll)
    }

    /// Keeps what the display showed of each scroll in `window` from now on.
    #[cfg(target_os = "macos")]
    pub fn watch<R: tauri::Runtime>(&self, window: &tauri::WebviewWindow<R>) {
        let record = self.clone();
        let limits = lervo_scroll_frames::Limits {
            rest_ms: LIMITS.rest_ms,
            most: LIMITS.most,
        };
        let watched = crate::web_view::of(window).is_some_and(|view| {
            lervo_scroll_frames::record_scrolls(view, limits, move |scroll| {
                let record = record.clone();
                // The file is written off the main thread, which draws the next scroll.
                tauri::async_runtime::spawn_blocking(move || {
                    if let Err(code) = record.write("scroll.shown", scroll) {
                        eprintln!("{code}");
                    }
                });
            })
        });
        if !watched {
            eprintln!("scroll_unwatched: this window's scrolls leave no record");
        }
    }

    #[cfg(not(target_os = "macos"))]
    pub fn watch<R: tauri::Runtime>(&self, _window: &tauri::WebviewWindow<R>) {}
}

/// Tells the page when a scroll is over and how much of it to keep.
#[tauri::command]
pub fn page_scroll_limits() -> ScrollLimits {
    LIMITS
}

/// Keeps what the page did during a scroll.
#[tauri::command(async)]
pub fn record_page_scroll(
    record: State<'_, ScrollRecord>,
    scroll: PageScroll,
) -> Result<(), String> {
    record.page(&scroll).map_err(str::to_owned)
}

#[cfg(test)]
mod tests {
    use lervo_session_transport::paths::Layout;
    use serde_json::{Value, json};

    use super::{LIMITS, PageScroll, ScrollRecord};

    fn scroll(wheels: usize) -> Value {
        let wheel = json!({ "atMs": 1.5, "ageMs": 2.0, "delta": -12.0 });
        json!({
            "startedAtMs": 1_798_000_000_000.0_f64,
            "wheels": vec![wheel; wheels],
            "frames": [{
                "atMs": 16.0, "paintMs": 3.0, "top": 40.5, "written": 0.0, "list": 9000.0,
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
}
