//! The first event of a momentum, as the web view gets it.
#![allow(
    unsafe_code,
    reason = "an event answers otherwise only as a class of its own, which the runtime gives"
)]

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{ClassType, define_class, msg_send};
use objc2_app_kit::NSEvent;

/// The part of its way the event keeps. The way macOS sped up and the way before that keep the
/// same part, since WebKit reads from the two how much to speed the whole momentum up.
const KEPT: f64 = 1.0 / 1024.0;

define_class!(
    /// An event that tells next to no way, and everything else as it was.
    // SAFETY: `NSEvent` asks nothing of a subclass, and this one adds no state and no `Drop`.
    #[unsafe(super(NSEvent))]
    #[name = "LervoMomentumStart"]
    struct MomentumStart;

    impl MomentumStart {
        #[unsafe(method(scrollingDeltaX))]
        fn way_x(&self) -> f64 {
            // SAFETY: the event this was answers it with a `CGFloat`.
            let way: f64 = unsafe { msg_send![super(self), scrollingDeltaX] };
            way * KEPT
        }

        #[unsafe(method(scrollingDeltaY))]
        fn way_y(&self) -> f64 {
            // SAFETY: the event this was answers it with a `CGFloat`.
            let way: f64 = unsafe { msg_send![super(self), scrollingDeltaY] };
            way * KEPT
        }

        /// WebKit asks an event for this one by its private name.
        #[unsafe(method(_unacceleratedScrollingDeltaX))]
        fn way_before_speed_x(&self) -> f64 {
            // SAFETY: the event this was answers it with a `CGFloat`.
            let way: f64 = unsafe { msg_send![super(self), _unacceleratedScrollingDeltaX] };
            way * KEPT
        }

        #[unsafe(method(_unacceleratedScrollingDeltaY))]
        fn way_before_speed_y(&self) -> f64 {
            // SAFETY: the event this was answers it with a `CGFloat`.
            let way: f64 = unsafe { msg_send![super(self), _unacceleratedScrollingDeltaY] };
            way * KEPT
        }
    }
);

/// A copy of `event` that tells next to no way. AppKit keeps the event it sent.
pub fn without_its_way(event: &NSEvent) -> Option<Retained<NSEvent>> {
    let copy = NSEvent::eventWithCGEvent(&*event.CGEvent()?)?;
    // SAFETY: the copy is an `NSEvent`, which `MomentumStart` extends without adding state.
    unsafe {
        AnyObject::set_class(copy.as_ref(), MomentumStart::class());
    }
    Some(copy)
}
