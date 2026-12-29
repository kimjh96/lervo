//! Reads one scroll as the person saw it (ADE conversation scroll, "The record of a scroll"): where
//! the page stood in each frame the display drew, when the trackpad's events reached the app, and
//! how long the app and the page worked or waited for a CPU between two frames. WebKit keeps the
//! page's scrolled layers in the app's own process, so the place read here is the place shown, not
//! the page's own belief of it.
//!
//! It holds numbers alone and reads nothing while no wheel turns.
#![cfg(target_os = "macos")]

mod cpu;
mod layers;
mod recorder;
mod scroll;
mod strict_timer;

pub use recorder::record_scrolls;
pub use scroll::{Frame, Limits, Place, Scroll, Wheel};
