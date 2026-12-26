//! Finds the native view that shows a window's page.
#![cfg(target_os = "macos")]

use tauri::{Runtime, WebviewWindow};

/// The window's `WKWebView`. The shell finds its `NSWindow` among the application's windows by
/// pointer and the view among that window's views, so it dereferences no raw pointer.
pub fn of<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Option<objc2::rc::Retained<objc2_app_kit::NSView>> {
    use objc2::runtime::{AnyClass, NSObjectProtocol};

    let main_thread = objc2::MainThreadMarker::new()?;
    let pointer = window.ns_window().ok()?;
    let ns_window = objc2_app_kit::NSApplication::sharedApplication(main_thread)
        .windows()
        .iter()
        .find(|ns_window| {
            objc2::rc::Retained::as_ptr(ns_window).cast::<std::ffi::c_void>()
                == pointer.cast_const()
        })?;
    let web_view = AnyClass::get(c"WKWebView")?;
    let mut views = vec![ns_window.contentView()?];
    while let Some(view) = views.pop() {
        if view.isKindOfClass(web_view) {
            return Some(view);
        }
        views.extend(view.subviews().iter());
    }
    None
}
