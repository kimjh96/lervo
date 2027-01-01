//! A page that rests at its end stays there while a trackpad pushes on, in a real `WKWebView` with
//! the events a trackpad sends. WebKit's own momentum first shows the leap this crate is for. When
//! that half fails, this macOS's WebKit no longer leaps, and the crate can go.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    unsafe_code,
    reason = "a test stops where it cannot go on, and a made event needs macOS's own calls"
)]

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
fn main() {
    on_mac::pushes_at_the_end();
}

#[cfg(target_os = "macos")]
mod on_mac {
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::ptr::NonNull;
    use std::rc::Rc;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{
        NSApplication, NSApplicationActivationPolicy, NSBackingStoreType, NSEvent, NSWindow,
        NSWindowStyleMask,
    };
    use objc2_core_graphics::{CGEvent, CGEventField, CGScrollEventUnit};
    use objc2_foundation::{NSDate, NSError, NSPoint, NSRect, NSRunLoop, NSSize, NSString};
    use objc2_web_kit::{WKWebView, WKWebViewConfiguration};

    /// A scroller that stands at its end and tells, when asked, how far it ever was from it.
    const PAGE: &str = "<body style='margin:0;overflow:hidden'>\
        <div id=s style='height:400px;overflow-y:auto;overscroll-behavior:none'>\
        <div style='height:20000px'></div></div><script>\
        s.scrollTop=1e6;const end=s.scrollTop;let far=0,heard=0;\
        s.addEventListener('wheel',()=>heard++,{passive:true});\
        (function look(){far=Math.max(far,end-s.scrollTop);requestAnimationFrame(look)})();\
        function told(){const t=far+' '+heard;far=0;heard=0;return t}</script>";

    /// One push: pixels, finger phase, and momentum phase, as Core Graphics numbers them. Each
    /// event comes a refresh after the one before.
    const PUSH: [(i32, i64, i64); 7] = [
        (-60, 1, 0),
        (-240, 2, 0),
        (-400, 2, 0),
        (0, 4, 0),
        (-470, 0, 1),
        (-440, 0, 2),
        (0, 0, 3),
    ];
    /// The share of a fast push's pixels that the hardware itself counted. macOS speeds the rest up.
    const HARDWARE_SHARE: f64 = 0.2;
    const REFRESH_MS: f64 = 1000.0 / 60.0;
    /// WebKit leaps only when a refresh follows the first momentum event closely, so the pushes
    /// begin at times spread over a refresh.
    const PUSHES: u32 = 32;
    const MOVED_PX: f64 = 1.0;

    type SetHardwarePart = unsafe extern "C-unwind" fn(NonNull<CGEvent>, *const c_void);

    #[link(name = "WebKit", kind = "framework")]
    unsafe extern "C" {}
    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOHIDEventCreateScrollEvent(
            allocator: *const c_void,
            time: u64,
            x: f64,
            y: f64,
            z: f64,
            options: u32,
        ) -> *const c_void;
        fn CFRelease(held: *const c_void);
        fn mach_absolute_time() -> u64;
        fn CGEventSetWindowLocation(event: NonNull<CGEvent>, at: NSPoint);
    }

    struct Scene {
        window: Retained<NSWindow>,
        web_view: Retained<WKWebView>,
        set_hardware_part: SetHardwarePart,
    }

    pub fn pushes_at_the_end() {
        let scene = Scene::open();
        let (far, heard) = scene.pushes();
        assert!(heard > 0, "the page heard no wheel");
        assert!(
            far > MOVED_PX,
            "WebKit's own momentum left the end still ({far} px, {heard} wheels): see whether this crate is still needed"
        );
        println!("WebKit's own momentum: {far} px from the end, {heard} wheels");

        assert!(lervo_momentum_start::start_where_the_fingers_left(
            &scene.web_view
        ));
        let (far, heard) = scene.pushes();
        assert!(heard > 0, "the page heard no wheel");
        assert!(far <= MOVED_PX, "the end moved {far} px");
        println!("the momentum started from its end: {far} px from the end, {heard} wheels");
    }

    impl Scene {
        fn open() -> Self {
            let main_thread = MainThreadMarker::new().unwrap();
            NSApplication::sharedApplication(main_thread)
                .setActivationPolicy(NSApplicationActivationPolicy::Accessory);
            let frame = NSRect::new(NSPoint::new(200.0, 200.0), NSSize::new(600.0, 400.0));
            let window = unsafe {
                NSWindow::initWithContentRect_styleMask_backing_defer(
                    NSWindow::alloc(main_thread),
                    frame,
                    NSWindowStyleMask::Borderless,
                    NSBackingStoreType::Buffered,
                    false,
                )
            };
            let web_view = unsafe {
                WKWebView::initWithFrame_configuration(
                    WKWebView::alloc(main_thread),
                    NSRect::new(NSPoint::new(0.0, 0.0), frame.size),
                    &WKWebViewConfiguration::new(main_thread),
                )
            };
            window.setContentView(Some(&web_view));
            assert!(lervo_webview_occlusion::draw_while_covered(&web_view));
            // Behind every other window, so the run takes no one's focus.
            window.orderBack(None);
            unsafe { web_view.loadHTMLString_baseURL(&NSString::from_str(PAGE), None) };
            let found =
                unsafe { libc::dlsym(libc::RTLD_DEFAULT, c"SLEventSetIOHIDEvent".as_ptr()) };
            assert!(!found.is_null());
            let scene = Self {
                window,
                web_view,
                set_hardware_part: unsafe {
                    std::mem::transmute::<*mut c_void, SetHardwarePart>(found)
                },
            };
            while scene.ask("typeof told") != "function" {
                rest(50.0);
            }
            rest(300.0);
            scene
        }

        /// The farthest the page was from its end over the pushes, and the wheels it heard.
        fn pushes(&self) -> (f64, u32) {
            self.ask("told()");
            for push in 0..PUSHES {
                for (pixels, finger, momentum) in PUSH {
                    self.send(pixels, finger, momentum);
                    rest(REFRESH_MS);
                }
                rest(150.0 + REFRESH_MS * f64::from(push) / f64::from(PUSHES));
            }
            let told = self.ask("told()");
            let (far, heard) = told.split_once(' ').unwrap();
            (far.parse().unwrap(), heard.parse().unwrap())
        }

        fn send(&self, pixels: i32, finger: i64, momentum: i64) {
            let event =
                CGEvent::new_scroll_wheel_event2(None, CGScrollEventUnit::Pixel, 1, pixels, 0, 0)
                    .unwrap();
            let window = i64::try_from(self.window.windowNumber()).unwrap();
            for (field, value) in [
                (CGEventField::ScrollWheelEventIsContinuous, 1),
                (CGEventField::ScrollWheelEventScrollPhase, finger),
                (CGEventField::ScrollWheelEventMomentumPhase, momentum),
                (CGEventField::MouseEventWindowUnderMousePointer, window),
                // The window an event is for, which has no public name.
                (CGEventField(51), window),
            ] {
                CGEvent::set_integer_value_field(Some(&event), field, value);
            }
            unsafe {
                CGEventSetWindowLocation(NonNull::from(&*event), NSPoint::new(300.0, 200.0));
                let hardware = IOHIDEventCreateScrollEvent(
                    std::ptr::null(),
                    mach_absolute_time(),
                    0.0,
                    f64::from(pixels) * HARDWARE_SHARE,
                    0.0,
                    0,
                );
                (self.set_hardware_part)(NonNull::from(&*event), hardware);
                CFRelease(hardware);
            }
            self.web_view
                .scrollWheel(&NSEvent::eventWithCGEvent(&event).unwrap());
        }

        fn ask(&self, script: &str) -> String {
            let answer = Rc::new(RefCell::new(None));
            let held = answer.clone();
            let done = RcBlock::new(move |value: *mut AnyObject, _: *mut NSError| {
                let value = unsafe { value.as_ref() };
                *held.borrow_mut() = Some(
                    value
                        .and_then(|value| value.downcast_ref::<NSString>())
                        .map_or_else(String::new, ToString::to_string),
                );
            });
            unsafe {
                self.web_view
                    .evaluateJavaScript_completionHandler(&NSString::from_str(script), Some(&done));
            }
            loop {
                if let Some(answer) = answer.borrow_mut().take() {
                    return answer;
                }
                rest(5.0);
            }
        }
    }

    /// Lets the run loop go on, as an app's does between events.
    fn rest(ms: f64) {
        NSRunLoop::currentRunLoop()
            .runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(ms / 1000.0));
    }
}
