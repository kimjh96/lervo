use block2::RcBlock;
use dispatch2::{
    _dispatch_source_type_timer, DispatchObject, DispatchQueue, DispatchRetained, DispatchSource,
    DispatchTime, dispatch_source_timer_flags_t,
};
use objc2::MainThreadMarker;

/// Calls the main thread once after each wait it is given, within a fraction of a millisecond when
/// the thread is free. The system puts the timers of a run loop off by more than that, to wake for
/// several at once: 1.6 ms late for a wait of 7 ms.
pub(crate) struct StrictTimer(DispatchRetained<DispatchSource>);

impl StrictTimer {
    pub(crate) fn new(_: MainThreadMarker, called: impl Fn() + 'static) -> Self {
        let called = RcBlock::new(called);
        #[allow(unsafe_code, reason = "a timer takes its block as a pointer")]
        // SAFETY: the type is the system's own and takes these flags. The source copies the block,
        // which runs on the main queue alone, so on the main thread, where it was made.
        let source = unsafe {
            let source = DispatchSource::new(
                (&raw const _dispatch_source_type_timer).cast_mut(),
                0,
                dispatch_source_timer_flags_t::DISPATCH_TIMER_STRICT.0 as usize,
                Some(DispatchQueue::main()),
            );
            source.set_event_handler_with_block(RcBlock::as_ptr(&called));
            source
        };
        source.set_timer(DispatchTime::FOREVER, u64::MAX, 0);
        source.activate();
        Self(source)
    }

    /// Calls once after `wait_ms`, in place of a wait still under way.
    pub(crate) fn call_after(&self, wait_ms: f64) {
        #[allow(
            clippy::cast_possible_truncation,
            reason = "a part of a nanosecond is no wait"
        )]
        let wait_ns = (wait_ms * 1e6) as i64;
        self.0
            .set_timer(DispatchTime::NOW.time(wait_ns), u64::MAX, 0);
    }
}
