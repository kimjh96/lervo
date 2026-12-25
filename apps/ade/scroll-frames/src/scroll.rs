use serde::Serialize;

/// When a scroll is over and how much of it is kept. The app says, since the page's own record of
/// the scroll holds to the same.
#[derive(Clone, Copy)]
pub struct Limits {
    /// How long after the last wheel event a scroll is over: its last frames are then drawn.
    pub rest_ms: f64,
    /// The most frames, and the most wheel events, one scroll holds. More are counted.
    pub most: usize,
}

/// One wheel event as it reached the app.
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Wheel {
    /// Since the scroll began, on the clock every time here is read from.
    pub at_ms: f64,
    /// How long after the system made the event the app took it.
    pub age_ms: f64,
    pub delta: f64,
    /// Whether the system made it after the fingers left the trackpad.
    pub momentum: bool,
}

/// One frame of the display.
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    /// When the frame was due, since the scroll began.
    pub at_ms: f64,
    /// How long the app's main thread left the display waiting for it: from when the frame before
    /// was due until the thread came to this one. The display link may call a free thread up to a
    /// refresh after the one it names, by about the same time all through a scroll, so only a rise
    /// above the scroll's median shows a busy thread.
    pub late_ms: f64,
    /// Where the scrolled page stood, in points.
    pub top: f64,
    /// CPU time used since the frame before, and time spent ready to run with no CPU free, summed
    /// over the threads of the app and of the page's process. None is time that could not be read.
    pub app_cpu_ms: Option<f64>,
    pub app_wait_ms: Option<f64>,
    pub page_cpu_ms: Option<f64>,
    pub page_wait_ms: Option<f64>,
}

/// Tells how late the main thread comes to each frame. A display link drops the refreshes a busy
/// thread missed and names only the newest, whose own time therefore never shows the delay. What the
/// link itself adds to every frame stays in: see `Frame::late_ms`.
#[derive(Default)]
pub(crate) struct Refreshes {
    due_before: Option<f64>,
}

impl Refreshes {
    /// Takes the frame the thread came to at `now`, which is due at `due`. The first frame counts
    /// from `refreshed`, the refresh the link names, since none was due before it.
    pub(crate) fn reach(&mut self, now: f64, refreshed: f64, due: f64) -> f64 {
        now - self.due_before.replace(due).unwrap_or(refreshed)
    }
}

/// A scroll from its first wheel event until the page rested.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scroll {
    /// The time of day it began, which the page's own record is matched by.
    pub started_at_ms: f64,
    /// How long the display shows one frame.
    pub refresh_ms: f64,
    pub wheels: Vec<Wheel>,
    pub frames: Vec<Frame>,
    /// Frames and wheel events past the most one scroll holds.
    pub uncounted: u32,
    #[serde(skip)]
    most: usize,
}

impl Scroll {
    pub(crate) fn begin(started_at_ms: f64, most: usize) -> Self {
        Self {
            started_at_ms,
            refresh_ms: 0.0,
            wheels: Vec::new(),
            frames: Vec::new(),
            uncounted: 0,
            most,
        }
    }

    pub(crate) fn wheel(&mut self, wheel: Wheel) {
        if self.wheels.len() < self.most {
            self.wheels.push(wheel);
        } else {
            self.uncounted += 1;
        }
    }

    pub(crate) fn frame(&mut self, frame: Frame) {
        if self.frames.len() < self.most {
            self.frames.push(frame);
        } else {
            self.uncounted += 1;
        }
    }

    /// Whether anything on screen moved; a wheel at the end of a page moves nothing.
    pub(crate) fn moved(&self) -> bool {
        self.frames
            .windows(2)
            .any(|pair| (pair[0].top - pair[1].top).abs() > f64::EPSILON)
    }
}

#[cfg(test)]
#[path = "../tests/unit/scroll.rs"]
mod tests;
