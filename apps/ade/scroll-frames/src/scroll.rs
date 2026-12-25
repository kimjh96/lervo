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
mod tests {
    use super::{Frame, Refreshes, Scroll};

    fn frame(top: f64) -> Frame {
        Frame {
            at_ms: 0.0,
            late_ms: 0.0,
            top,
            app_cpu_ms: None,
            app_wait_ms: None,
            page_cpu_ms: None,
            page_wait_ms: None,
        }
    }

    #[test]
    fn a_blocked_thread_shows_in_the_frame_after_it() {
        let mut refreshes = Refreshes::default();
        let late = [
            refreshes.reach(101.0, 100.0, 110.0),
            refreshes.reach(111.0, 110.0, 120.0),
            // The thread sleeps through ten refreshes, and the link names only the newest.
            refreshes.reach(221.0, 220.0, 230.0),
            refreshes.reach(231.0, 230.0, 240.0),
        ];
        assert_eq!(late.map(f64::round), [1.0, 1.0, 101.0, 1.0]);
    }

    #[test]
    fn time_that_could_not_be_read_is_written_as_null() -> Result<(), serde_json::Error> {
        let line = serde_json::to_value(frame(1.0))?;
        assert!(line["pageCpuMs"].is_null() && line["appWaitMs"].is_null());
        Ok(())
    }

    #[test]
    fn a_scroll_that_moves_nothing_is_told_from_one_that_does() {
        let mut scroll = Scroll::begin(0.0, 4);
        scroll.frame(frame(10.0));
        scroll.frame(frame(10.0));
        assert!(!scroll.moved());
        scroll.frame(frame(9.5));
        assert!(scroll.moved());
    }

    #[test]
    fn a_scroll_without_end_stays_bounded_and_says_what_it_left_out() {
        let mut scroll = Scroll::begin(0.0, 4);
        for _ in 0..7 {
            scroll.frame(frame(0.0));
        }
        assert_eq!((scroll.frames.len(), scroll.uncounted), (4, 3));
    }
}
