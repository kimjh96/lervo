use std::cell::{OnceCell, RefCell};
use std::ptr::NonNull;
use std::time::{SystemTime, UNIX_EPOCH};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{NSObject, NSObjectProtocol};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{NSEvent, NSEventMask, NSEventPhase, NSView};
use objc2_foundation::{
    NSNumber, NSObjectNSKeyValueCoding, NSProcessInfo, NSRunLoop, NSRunLoopCommonModes, ns_string,
};
use objc2_quartz_core::CADisplayLink;

use crate::cpu::{self, Cpu};
use crate::layers::Scrollers;
use crate::scroll::{Frame, REST_MS, Scroll, Wheel};

/// A scroll under way.
struct Turning {
    scroll: Scroll,
    scrollers: Scrollers,
    /// On the system's uptime clock, which events and frames are stamped by.
    began: f64,
    last_wheel: f64,
    page: i32,
    app_cpu: Cpu,
    page_cpu: Cpu,
}

struct Watch {
    web_view: Retained<NSView>,
    keep: Box<dyn Fn(Scroll)>,
    link: OnceCell<Retained<CADisplayLink>>,
    turning: RefCell<Option<Turning>>,
    app: i32,
    tick_ms: f64,
}

define_class!(
    // SAFETY: `NSObject` asks nothing of a subclass, and this one implements no `Drop`.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "LervoScrollFrames"]
    #[ivars = Watch]
    struct Recorder;

    // SAFETY: `NSObjectProtocol` asks for nothing beyond `NSObject`.
    unsafe impl NSObjectProtocol for Recorder {}

    impl Recorder {
        // SAFETY: a display link calls its target with itself, as this signature says.
        #[unsafe(method(frame:))]
        fn frame(&self, link: &CADisplayLink) {
            self.draw(link);
        }
    }
);

/// The system's uptime in milliseconds.
fn uptime_ms() -> f64 {
    NSProcessInfo::processInfo().systemUptime() * 1e3
}

fn time_of_day_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |since| since.as_secs_f64() * 1e3)
}

/// The process that runs the view's page. WebKit names it only by key.
fn page_process(web_view: &NSView) -> Option<i32> {
    if !web_view.respondsToSelector(sel!(_webProcessIdentifier)) {
        return None;
    }
    web_view
        .valueForKey(ns_string!("_webProcessIdentifier"))?
        .downcast::<NSNumber>()
        .ok()
        .map(|pid| pid.intValue())
}

impl Recorder {
    fn wheel(&self, event: &NSEvent) {
        let watch = self.ivars();
        let Some(link) = watch.link.get() else {
            return;
        };
        let now = uptime_ms();
        let mut turning = watch.turning.borrow_mut();
        let turning = turning.get_or_insert_with(|| {
            let page = page_process(&watch.web_view).unwrap_or(-1);
            link.setPaused(false);
            Turning {
                scroll: Scroll::begin(time_of_day_ms()),
                scrollers: Scrollers::of(&watch.web_view),
                began: now,
                last_wheel: now,
                page,
                app_cpu: cpu::read(watch.app, watch.tick_ms).unwrap_or_default(),
                page_cpu: cpu::read(page, watch.tick_ms).unwrap_or_default(),
            }
        });
        turning.last_wheel = now;
        turning.scroll.wheel(Wheel {
            at_ms: now - turning.began,
            age_ms: now - event.timestamp() * 1e3,
            delta: event.scrollingDeltaY(),
            momentum: event.momentumPhase() != NSEventPhase::None,
        });
    }

    fn draw(&self, link: &CADisplayLink) {
        let watch = self.ivars();
        let now = uptime_ms();
        let mut slot = watch.turning.borrow_mut();
        let Some(turning) = slot.as_mut() else {
            link.setPaused(true);
            return;
        };
        let app = cpu::read(watch.app, watch.tick_ms).unwrap_or(turning.app_cpu);
        let page = cpu::read(turning.page, watch.tick_ms).unwrap_or(turning.page_cpu);
        let app_used = app.since(turning.app_cpu);
        let page_used = page.since(turning.page_cpu);
        turning.app_cpu = app;
        turning.page_cpu = page;
        turning.scroll.refresh_ms = link.duration() * 1e3;
        if let Some(top) = turning.scrollers.top() {
            let due = link.targetTimestamp() * 1e3;
            turning.scroll.frame(Frame {
                at_ms: due - turning.began,
                late_ms: now - due,
                top,
                app_cpu_ms: app_used.ran,
                app_wait_ms: app_used.waited,
                page_cpu_ms: page_used.ran,
                page_wait_ms: page_used.waited,
            });
        }
        if now - turning.last_wheel < REST_MS {
            return;
        }
        link.setPaused(true);
        let ended = slot.take();
        drop(slot);
        if let Some(ended) = ended.filter(|ended| ended.scroll.moved()) {
            (watch.keep)(ended.scroll);
        }
    }
}

/// Gives `keep` each scroll of `web_view`, a `WKWebView`, once the page rests. It lasts as long as
/// the app does. Answers whether the system gave it the wheel's events.
#[must_use]
pub fn record_scrolls(web_view: Retained<NSView>, keep: impl Fn(Scroll) + 'static) -> bool {
    let Some(main_thread) = MainThreadMarker::new() else {
        return false;
    };
    let recorder = Recorder::alloc(main_thread).set_ivars(Watch {
        web_view: web_view.clone(),
        keep: Box::new(keep),
        link: OnceCell::new(),
        turning: RefCell::new(None),
        app: i32::try_from(std::process::id()).unwrap_or(-1),
        tick_ms: cpu::tick_ms(),
    });
    #[allow(
        unsafe_code,
        reason = "an Objective-C object is made by its superclass"
    )]
    // SAFETY: the superclass's `init` takes nothing and returns this object.
    let recorder: Retained<Recorder> = unsafe { msg_send![super(recorder), init] };
    #[allow(
        unsafe_code,
        reason = "a display link names its target's method by selector"
    )]
    // SAFETY: `Recorder` answers `frame:` with a display link, and the link is given to the main
    // run loop, on the main thread.
    let link = unsafe {
        let link = web_view.displayLinkWithTarget_selector(&recorder, sel!(frame:));
        link.setPaused(true);
        link.addToRunLoop_forMode(&NSRunLoop::mainRunLoop(), NSRunLoopCommonModes);
        link
    };
    if recorder.ivars().link.set(link).is_err() {
        return false;
    }
    let heard = RcBlock::new(move |event: NonNull<NSEvent>| {
        #[allow(unsafe_code, reason = "AppKit hands the event as a pointer")]
        // SAFETY: AppKit hands a live event for the time of this call.
        recorder.wheel(unsafe { event.as_ref() });
        event.as_ptr()
    });
    #[allow(unsafe_code, reason = "AppKit takes the event back as a pointer")]
    // SAFETY: the block returns the event it was given, so AppKit goes on to deliver it unchanged.
    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::ScrollWheel, &heard)
    };
    monitor.is_some()
}
