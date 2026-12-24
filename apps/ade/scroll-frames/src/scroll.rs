use serde::Serialize;

/// How long after the last wheel event a scroll is over: its last frames are then drawn.
pub(crate) const REST_MS: f64 = 400.0;
/// The most frames and wheel events one scroll holds, about 17 s at 120 Hz. More are counted.
const MOST: usize = 2048;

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
    /// How long after that the app's main thread came to it; 0 or less is in time.
    pub late_ms: f64,
    /// Where the scrolled page stood, in points.
    pub top: f64,
    /// CPU time used since the frame before, and time spent ready to run with no CPU free, summed
    /// over the threads of the app and of the page's process.
    pub app_cpu_ms: f64,
    pub app_wait_ms: f64,
    pub page_cpu_ms: f64,
    pub page_wait_ms: f64,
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
}

impl Scroll {
    pub(crate) fn begin(started_at_ms: f64) -> Self {
        Self {
            started_at_ms,
            refresh_ms: 0.0,
            wheels: Vec::new(),
            frames: Vec::new(),
            uncounted: 0,
        }
    }

    pub(crate) fn wheel(&mut self, wheel: Wheel) {
        if self.wheels.len() < MOST {
            self.wheels.push(wheel);
        } else {
            self.uncounted += 1;
        }
    }

    pub(crate) fn frame(&mut self, frame: Frame) {
        if self.frames.len() < MOST {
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
    use super::{Frame, MOST, Scroll};

    fn frame(top: f64) -> Frame {
        Frame {
            at_ms: 0.0,
            late_ms: 0.0,
            top,
            app_cpu_ms: 0.0,
            app_wait_ms: 0.0,
            page_cpu_ms: 0.0,
            page_wait_ms: 0.0,
        }
    }

    #[test]
    fn a_scroll_that_moves_nothing_is_told_from_one_that_does() {
        let mut scroll = Scroll::begin(0.0);
        scroll.frame(frame(10.0));
        scroll.frame(frame(10.0));
        assert!(!scroll.moved());
        scroll.frame(frame(9.5));
        assert!(scroll.moved());
    }

    #[test]
    fn a_scroll_without_end_stays_bounded_and_says_what_it_left_out() {
        let mut scroll = Scroll::begin(0.0);
        for _ in 0..MOST + 3 {
            scroll.frame(frame(0.0));
        }
        assert_eq!((scroll.frames.len(), scroll.uncounted), (MOST, 3));
    }
}
