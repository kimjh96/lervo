//! A page that rests at its end stays there while a trackpad pushes on, in a real `WKWebView` with
//! the events a trackpad sends. WebKit alone first shows the leap this crate is for. When that half
//! fails, this macOS's WebKit no longer leaps, and the crate can go. In the middle of the page a
//! push goes as far as by WebKit alone.

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
fn main() -> Result<(), &'static str> {
    on_mac::pushes()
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

    /// A scroller that stands at its end and tells, when asked, how far it was from it since.
    const PAGE: &str = "<body style='margin:0;overflow:hidden'>\
        <div id=s style='height:400px;overflow-y:auto;overscroll-behavior:none'>\
        <div style='height:20000px'></div></div><script>\
        s.scrollTop=1e6;const end=s.scrollTop;let far=0,heard=0;\
        s.addEventListener('wheel',()=>heard++,{passive:true});\
        (function look(){far=Math.max(far,end-s.scrollTop);requestAnimationFrame(look)})();\
        function told(){const t=far+' '+heard;far=0;heard=0;return t}</script>";
    const WINDOW: NSSize = NSSize::new(600.0, 400.0);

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
    /// The share of its pixels the hardware counted. With it WebKit's curve begins 1% short of the
    /// first event; it began 4 to 8% short with the owner's trackpad.
    const HARDWARE_SHARE: f64 = 0.8;
    /// How many pushes came fast after one another, by which macOS speeds them up.
    const FAST_PUSHES: i64 = 60;
    /// The window an event is for, which has no public name.
    const EVENT_WINDOW: CGEventField = CGEventField(51);

    const REFRESH_MS: f64 = 1000.0 / 60.0;
    /// WebKit leaps only when a refresh follows the first momentum event closely, so the pushes
    /// begin at times spread over a refresh.
    const PUSHES: u32 = 32;
    const BETWEEN_PUSHES_MS: f64 = 150.0;
    /// Long enough for a push's momentum to run out.
    const MOMENTUM_MS: f64 = 2500.0;
    /// Long enough for the page to draw where it was put.
    const DRAWN_MS: f64 = 300.0;
    const ASK_AGAIN_MS: f64 = 5.0;

    const MOVED_PX: f64 = 1.0;
    /// How far two equal pushes may differ in their way: WebKit reckons it from when each wheel came.
    const SAME_WAY: f64 = 0.05;

    /// `void SLEventSetIOHIDEvent(CGEventRef, IOHIDEventRef)`, which has no public header. WebKit
    /// makes its own momentum only for an event with a hardware part, as a trackpad's has.
    type SetHardwarePart = unsafe extern "C-unwind" fn(NonNull<CGEvent>, *const c_void);

    #[link(name = "WebKit", kind = "framework")]
    #[allow(unsafe_code, reason = "loads WebKit, and declares nothing to call")]
    unsafe extern "C" {}
    #[link(name = "IOKit", kind = "framework")]
    #[allow(
        unsafe_code,
        reason = "macOS's makers of a hardware event have no binding"
    )]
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

    pub fn pushes() -> Result<(), &'static str> {
        let scene = Scene::open()?;
        let (leapt, heard) = scene.pushes_at_the_end()?;
        let way = scene.push_in_the_middle()?;
        println!("WebKit alone: {leapt} px from the end, {heard} wheels, {way} px in the middle");
        assert!(heard > 0, "the page heard no wheel");
        assert!(
            leapt > MOVED_PX,
            "the end held without this crate: see whether it is still needed"
        );

        assert!(lervo_momentum_start::start_where_the_fingers_left(
            &scene.web_view
        ));
        let (left, heard) = scene.pushes_at_the_end()?;
        let same_way = scene.push_in_the_middle()?;
        println!("with this crate: {left} px, {heard} wheels, {same_way} px in the middle");
        assert!(heard > 0, "the page heard no wheel");
        assert!(left <= MOVED_PX, "the end moved {left} px");
        assert!(
            (same_way - way).abs() <= way * SAME_WAY,
            "a push in the middle went {same_way} px, not {way}"
        );
        Ok(())
    }

    impl Scene {
        fn open() -> Result<Self, &'static str> {
            let main_thread = MainThreadMarker::new().ok_or("not on the main thread")?;
            NSApplication::sharedApplication(main_thread)
                .setActivationPolicy(NSApplicationActivationPolicy::Accessory);
            let window = window(main_thread);
            let web_view = web_view(main_thread);
            window.setContentView(Some(&web_view));
            assert!(lervo_webview_occlusion::draw_while_covered(&web_view));
            // Behind every other window, so the run takes no one's focus.
            window.orderBack(None);
            let scene = Self {
                window,
                web_view,
                set_hardware_part: set_hardware_part().ok_or("no SLEventSetIOHIDEvent")?,
            };
            while scene.ask("typeof told") != "function" {
                rest(ASK_AGAIN_MS);
            }
            rest(DRAWN_MS);
            Ok(scene)
        }

        /// The farthest the page was from its end over the pushes, and the wheels it heard.
        fn pushes_at_the_end(&self) -> Result<(f64, u32), &'static str> {
            self.ask("s.scrollTop=1e6");
            rest(DRAWN_MS);
            self.ask("told()");
            for push in 0..PUSHES {
                self.push()?;
                rest(BETWEEN_PUSHES_MS + REFRESH_MS * f64::from(push) / f64::from(PUSHES));
            }
            let told = self.ask("told()");
            let (far, heard) = told.split_once(' ').ok_or("the page told nothing")?;
            Ok((number(far)?, heard.parse().map_err(|_| "no count")?))
        }

        /// How far one push takes the page from its middle.
        fn push_in_the_middle(&self) -> Result<f64, &'static str> {
            rest(MOMENTUM_MS);
            let from = number(&self.ask("s.scrollTop=5000;String(s.scrollTop)"))?;
            rest(DRAWN_MS);
            self.push()?;
            rest(MOMENTUM_MS);
            Ok(number(&self.ask("String(s.scrollTop)"))? - from)
        }

        fn push(&self) -> Result<(), &'static str> {
            for (pixels, finger, momentum) in PUSH {
                let event = self
                    .event(pixels, finger, momentum)
                    .ok_or("macOS made no wheel event")?;
                self.web_view.scrollWheel(&event);
                rest(REFRESH_MS);
            }
            Ok(())
        }

        fn event(&self, pixels: i32, finger: i64, momentum: i64) -> Option<Retained<NSEvent>> {
            let event =
                CGEvent::new_scroll_wheel_event2(None, CGScrollEventUnit::Pixel, 1, pixels, 0, 0)?;
            for (field, value) in [
                (CGEventField::ScrollWheelEventIsContinuous, 1),
                (CGEventField::ScrollWheelEventScrollPhase, finger),
                (CGEventField::ScrollWheelEventMomentumPhase, momentum),
                (CGEventField::ScrollWheelEventScrollCount, FAST_PUSHES),
                (
                    EVENT_WINDOW,
                    i64::try_from(self.window.windowNumber()).ok()?,
                ),
            ] {
                CGEvent::set_integer_value_field(Some(&event), field, value);
            }
            let middle = NSPoint::new(WINDOW.width / 2.0, WINDOW.height / 2.0);
            let counted = f64::from(pixels) * HARDWARE_SHARE;
            #[allow(
                unsafe_code,
                reason = "macOS's makers of a hardware event have no binding"
            )]
            // SAFETY: the event is alive, the hardware part is made here, kept by the event, and
            // released once.
            unsafe {
                let made = mach_absolute_time();
                let hardware =
                    IOHIDEventCreateScrollEvent(std::ptr::null(), made, 0.0, counted, 0.0, 0);
                CGEventSetWindowLocation(NonNull::from(&*event), middle);
                (self.set_hardware_part)(NonNull::from(&*event), hardware);
                CFRelease(hardware);
            }
            NSEvent::eventWithCGEvent(&event)
        }

        /// What `script` comes to in the page, as text.
        fn ask(&self, script: &str) -> String {
            let answer = Rc::new(RefCell::new(None));
            let held = Rc::clone(&answer);
            let done = RcBlock::new(move |value: *mut AnyObject, _: *mut NSError| {
                #[allow(unsafe_code, reason = "WebKit hands the answer as a pointer")]
                // SAFETY: the answer, when there is one, lives for the time of this call.
                let value = unsafe { value.as_ref() };
                let text = value.and_then(|value| value.downcast_ref::<NSString>());
                *held.borrow_mut() = Some(text.map(ToString::to_string).unwrap_or_default());
            });
            #[allow(unsafe_code, reason = "the binding cannot tell the answer's type")]
            // SAFETY: the block takes what WebKit gives: an object or none, and an error or none.
            unsafe {
                self.web_view
                    .evaluateJavaScript_completionHandler(&NSString::from_str(script), Some(&done));
            }
            loop {
                if let Some(answer) = answer.borrow_mut().take() {
                    return answer;
                }
                rest(ASK_AGAIN_MS);
            }
        }
    }

    fn window(main_thread: MainThreadMarker) -> Retained<NSWindow> {
        #[allow(
            unsafe_code,
            reason = "a window in code may release itself as it closes"
        )]
        // SAFETY: this window is never closed.
        unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(main_thread),
                NSRect::new(NSPoint::new(200.0, 200.0), WINDOW),
                NSWindowStyleMask::Borderless,
                NSBackingStoreType::Buffered,
                false,
            )
        }
    }

    fn web_view(main_thread: MainThreadMarker) -> Retained<WKWebView> {
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), WINDOW);
        #[allow(unsafe_code, reason = "WebKit's binding marks every call so")]
        // SAFETY: made and loaded on the main thread, where WebKit must be called.
        unsafe {
            let web_view = WKWebView::initWithFrame_configuration(
                WKWebView::alloc(main_thread),
                frame,
                &WKWebViewConfiguration::new(main_thread),
            );
            web_view.loadHTMLString_baseURL(&NSString::from_str(PAGE), None);
            web_view
        }
    }

    fn set_hardware_part() -> Option<SetHardwarePart> {
        #[allow(
            unsafe_code,
            reason = "a call without a public header is found by name"
        )]
        // SAFETY: looks a name up among what the process has loaded.
        let found = unsafe { libc::dlsym(libc::RTLD_DEFAULT, c"SLEventSetIOHIDEvent".as_ptr()) };
        #[allow(unsafe_code, reason = "a looked-up symbol has no type of its own")]
        // SAFETY: the symbol is this function, and a null one is none.
        unsafe {
            std::mem::transmute::<*mut c_void, Option<SetHardwarePart>>(found)
        }
    }

    fn number(text: &str) -> Result<f64, &'static str> {
        text.parse().map_err(|_| "the page told no number")
    }

    /// Lets the run loop go on, as an app's does between events.
    fn rest(ms: f64) {
        NSRunLoop::currentRunLoop()
            .runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(ms / 1000.0));
    }
}
