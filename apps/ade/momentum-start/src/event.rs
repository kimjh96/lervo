//! The first event of a momentum, as the web view gets it.
#![allow(
    unsafe_code,
    reason = "an event answers otherwise only as a class of its own, which the runtime gives"
)]

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{ClassType, define_class, msg_send};
use objc2_app_kit::NSEvent;

/// The part the event tells of the way it had before macOS sped it up. WebKit's curve begins at
/// about nine tenths of that way, so a half leaves nothing to take back. Told none, the page stood
/// for a frame as the fingers left, whenever a frame fell before the curve began.
const TOLD: f64 = 0.5;

/// What the event tells instead of its way, and of the way before macOS sped it up. WebKit reads
/// how much to speed the whole momentum up from the one over the other, so their ratio stays.
fn told(way: f64, before_speed: f64) -> (f64, f64) {
    if way == 0.0 {
        return (0.0, 0.0);
    }
    let told = before_speed * TOLD;
    (told, told * before_speed / way)
}

define_class!(
    /// An event that tells a shorter way, and everything else as it was.
    // SAFETY: `NSEvent` asks nothing of a subclass, and this one adds no state and no `Drop`.
    #[unsafe(super(NSEvent))]
    #[name = "LervoMomentumStart"]
    struct MomentumStart;

    impl MomentumStart {
        #[unsafe(method(scrollingDeltaX))]
        fn way_x(&self) -> f64 {
            self.told_x().0
        }

        #[unsafe(method(scrollingDeltaY))]
        fn way_y(&self) -> f64 {
            self.told_y().0
        }

        /// WebKit asks an event for this one by its private name.
        #[unsafe(method(_unacceleratedScrollingDeltaX))]
        fn way_before_speed_x(&self) -> f64 {
            self.told_x().1
        }

        #[unsafe(method(_unacceleratedScrollingDeltaY))]
        fn way_before_speed_y(&self) -> f64 {
            self.told_y().1
        }
    }
);

impl MomentumStart {
    fn told_x(&self) -> (f64, f64) {
        // SAFETY: the event this was answers both with a `CGFloat`.
        unsafe {
            told(
                msg_send![super(self), scrollingDeltaX],
                msg_send![super(self), _unacceleratedScrollingDeltaX],
            )
        }
    }

    fn told_y(&self) -> (f64, f64) {
        // SAFETY: as above.
        unsafe {
            told(
                msg_send![super(self), scrollingDeltaY],
                msg_send![super(self), _unacceleratedScrollingDeltaY],
            )
        }
    }
}

/// A copy of `event` that tells a shorter way. AppKit keeps the event it sent.
pub fn with_a_shorter_way(event: &NSEvent) -> Option<Retained<NSEvent>> {
    let copy = NSEvent::eventWithCGEvent(&*event.CGEvent()?)?;
    // SAFETY: the copy is an `NSEvent`, which `MomentumStart` extends without adding state.
    unsafe {
        AnyObject::set_class(copy.as_ref(), MomentumStart::class());
    }
    Some(copy)
}

#[cfg(test)]
mod tests {
    use super::{TOLD, told};

    #[test]
    fn a_sped_up_push_keeps_its_speed_and_tells_half_its_own_way() {
        let (way, before_speed) = told(-600.0, -400.0);
        assert!((way - -400.0 * TOLD).abs() < 1e-9);
        assert!((way / before_speed - 1.5).abs() < 1e-9);
    }

    #[test]
    fn an_event_without_a_way_tells_none() {
        assert_eq!(told(0.0, 0.0), (0.0, 0.0));
    }
}
