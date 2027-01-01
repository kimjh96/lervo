//! The record of each scroll (ADE conversation scroll, "The record of a scroll"): what the display
//! showed, which the shell reads itself, and what the page did meanwhile, which the interface tells.
//! Both hold numbers alone, so no conversation text can reach the file.

use lervo_session_transport::paths::Layout;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::record_lines::{append, line};

/// Bytes in the current file before it rotates; a scroll of two seconds at 120 Hz takes about 60 KiB.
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
    /// The most frames, the most places, and the most wheel events one scroll holds.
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
    draw_ms: f64,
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
#[path = "../tests/unit/scroll_record.rs"]
mod tests;
