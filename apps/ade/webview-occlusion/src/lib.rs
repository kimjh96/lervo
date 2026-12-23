//! WebKit stops the frames of a window that other windows cover or that stands in another Space,
//! so a measured window, which opens behind the app a person is using, measured nothing on a
//! screen that app fills (pli_38cafb8e). WebKit can be told not to look at what covers a webview's
//! window. A window that is not on screen at all still counts as hidden and draws nothing, so an
//! app that never shows its window is still caught.
#![cfg(target_os = "macos")]

use objc2::runtime::{AnyClass, NSObjectProtocol};
use objc2::{msg_send, sel};
use objc2_app_kit::NSView;

/// Makes `web_view`, a `WKWebView`, draw while its window is covered. Answers whether WebKit took
/// the setting: a view of another class, or a WebKit without the setting, is left as it is.
#[must_use]
pub fn draw_while_covered(web_view: &NSView) -> bool {
    let is_web_view =
        AnyClass::get(c"WKWebView").is_some_and(|class| web_view.isKindOfClass(class));
    if !is_web_view || !web_view.respondsToSelector(sel!(_setWindowOcclusionDetectionEnabled:)) {
        return false;
    }
    // SAFETY: the view answers this selector, which WebKit declares on `WKWebView` as
    // `- (void)_setWindowOcclusionDetectionEnabled:(BOOL)enabled`, and `&NSView` exists only on
    // the main thread, where WebKit must be called.
    #[allow(unsafe_code, reason = "WebKit's setting has no safe binding")]
    unsafe {
        let () = msg_send![web_view, _setWindowOcclusionDetectionEnabled: false];
    }
    true
}

#[cfg(test)]
mod tests {
    use objc2::runtime::AnyClass;
    use objc2::sel;

    #[link(name = "WebKit", kind = "framework")]
    #[allow(unsafe_code, reason = "loads WebKit, and declares nothing to call")]
    unsafe extern "C" {}

    /// A macOS whose WebKit drops the setting fails here, by name, before a release's check does.
    #[test]
    fn this_macs_webkit_has_the_setting() {
        let web_view = AnyClass::get(c"WKWebView");
        assert!(web_view.is_some_and(|class| {
            class.responds_to(sel!(_setWindowOcclusionDetectionEnabled:))
        }));
    }
}
