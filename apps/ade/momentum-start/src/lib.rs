//! Keeps a page from leaping away from its end when a trackpad pushes on.
//!
//! WebKit makes the momentum of a trackpad's scroll itself. It scrolls the page by the whole first
//! momentum event, and at the next refresh to where its own curve has got by then, which is back,
//! because the curve has only begun. In the middle of a page the two fall together. At an end the
//! way forward is cut off and the way back is not, so the page leaps from its end and returns
//! (pli_c61e788d). The curve already counts the first event's way, so here that event carries less
//! than the curve begins with: WebKit has nothing to take back, and the page glides as far as
//! before.
#![cfg(target_os = "macos")]

mod event;

use std::ffi::{CStr, c_char};
use std::ptr::NonNull;
use std::sync::OnceLock;

use objc2::runtime::{AnyClass, AnyObject, Imp, NSObjectProtocol, Sel};
use objc2::{ClassType, ffi, sel};
use objc2_app_kit::{NSEvent, NSEventPhase, NSView};

/// `- (void)scrollWheel:(NSEvent *)event`.
type ScrollWheel = unsafe extern "C-unwind" fn(NonNull<AnyObject>, Sel, NonNull<NSEvent>);
const SCROLL_WHEEL_TYPES: &CStr = c"v@:@";

/// What the web view's class did with a wheel before.
static BEFORE: OnceLock<ScrollWheel> = OnceLock::new();

/// Makes `web_view`, a `WKWebView`, and every view of its class start each momentum from where the
/// fingers left it. Answers whether it does: a view of another class, or a macOS whose events tell
/// their ways by other names, is left as it is.
#[must_use]
pub fn start_where_the_fingers_left(web_view: &NSView) -> bool {
    if BEFORE.get().is_some() {
        return true;
    }
    let class = web_view.class();
    let is_web_view = AnyClass::get(c"WKWebView")
        .is_some_and(|web_view_class| web_view.isKindOfClass(web_view_class));
    let tells_both_ways = NSEvent::class().responds_to(sel!(_unacceleratedScrollingDeltaY));
    let (true, true, Some(method)) = (
        is_web_view,
        tells_both_ways,
        class.instance_method(sel!(scrollWheel:)),
    ) else {
        return false;
    };
    #[allow(unsafe_code, reason = "a method's code has no type of its own")]
    // SAFETY: AppKit declares `scrollWheel:` with this signature on `NSResponder`.
    let before = unsafe { std::mem::transmute::<Imp, ScrollWheel>(method.implementation()) };
    if BEFORE.set(before).is_err() {
        return true;
    }
    let types: *const c_char = SCROLL_WHEEL_TYPES.as_ptr();
    #[allow(
        unsafe_code,
        reason = "a class takes a method only through the runtime"
    )]
    // SAFETY: the class is registered, and `scroll_wheel` has the signature the types name.
    unsafe {
        let code = std::mem::transmute::<ScrollWheel, Imp>(scroll_wheel);
        ffi::class_replaceMethod(
            std::ptr::from_ref(class).cast_mut(),
            sel!(scrollWheel:),
            code,
            types,
        );
    }
    true
}

/// Hands the web view each event as it came, but for the first of a momentum.
#[allow(unsafe_code, reason = "AppKit calls it as a method")]
unsafe extern "C-unwind" fn scroll_wheel(
    view: NonNull<AnyObject>,
    selector: Sel,
    event: NonNull<NSEvent>,
) {
    let Some(before) = BEFORE.get() else {
        return;
    };
    // SAFETY: AppKit hands a live event for the time of this call.
    let heard = unsafe { event.as_ref() };
    let start = (heard.momentumPhase() == NSEventPhase::Began)
        .then(|| event::with_a_shorter_way(heard))
        .flatten();
    let given = start.as_deref().map_or(event, NonNull::from);
    // SAFETY: the code the class had for this selector, called as AppKit called this one.
    unsafe { before(view, selector, given) };
}
