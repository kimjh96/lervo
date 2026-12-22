//! The AppKit window and the web view behind a measured Tauri window. Each is found among the
//! application's own objects by comparing pointers, so nothing here dereferences a raw pointer. AppKit
//! must be read on the main thread; both answer none anywhere else.

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, NSObjectProtocol};
use objc2_app_kit::{NSApplication, NSView, NSWindow};
use tauri::WebviewWindow;

/// The `NSWindow` that shows `window`.
pub fn ns_window(window: &WebviewWindow) -> Option<Retained<NSWindow>> {
    let main_thread = objc2::MainThreadMarker::new()?;
    let pointer = window.ns_window().ok()?;
    NSApplication::sharedApplication(main_thread)
        .windows()
        .iter()
        .find(|ns_window| {
            Retained::as_ptr(ns_window).cast::<std::ffi::c_void>() == pointer.cast_const()
        })
}

/// The `WKWebView` among the window's views.
pub fn web_view(ns_window: &NSWindow) -> Option<Retained<NSView>> {
    let class = AnyClass::get(c"WKWebView")?;
    let mut views = vec![ns_window.contentView()?];
    while let Some(view) = views.pop() {
        if view.isKindOfClass(class) {
            return Some(view);
        }
        views.extend(view.subviews().iter());
    }
    None
}
