use super::{Frame, Refreshes, Scroll};

fn frame(top: f64) -> Frame {
    Frame {
        at_ms: 0.0,
        late_ms: 0.0,
        top,
        app_cpu_ms: None,
        app_wait_ms: None,
        page_cpu_ms: None,
        page_wait_ms: None,
    }
}

#[test]
fn a_blocked_thread_shows_in_the_frame_after_it() {
    let mut refreshes = Refreshes::default();
    let late = [
        refreshes.reach(101.0, 100.0, 110.0),
        refreshes.reach(111.0, 110.0, 120.0),
        // The thread sleeps through ten refreshes, and the link names only the newest.
        refreshes.reach(221.0, 220.0, 230.0),
        refreshes.reach(231.0, 230.0, 240.0),
    ];
    assert_eq!(late.map(f64::round), [1.0, 1.0, 101.0, 1.0]);
}

#[test]
fn time_that_could_not_be_read_is_written_as_null() -> Result<(), serde_json::Error> {
    let line = serde_json::to_value(frame(1.0))?;
    assert!(line["pageCpuMs"].is_null() && line["appWaitMs"].is_null());
    Ok(())
}

#[test]
fn a_scroll_that_moves_nothing_is_told_from_one_that_does() {
    let mut scroll = Scroll::begin(0.0, 4);
    scroll.frame(frame(10.0));
    scroll.frame(frame(10.0));
    assert!(!scroll.moved());
    scroll.frame(frame(9.5));
    assert!(scroll.moved());
}

#[test]
fn a_scroll_without_end_stays_bounded_and_says_what_it_left_out() {
    let mut scroll = Scroll::begin(0.0, 4);
    for _ in 0..7 {
        scroll.frame(frame(0.0));
    }
    assert_eq!((scroll.frames.len(), scroll.uncounted), (4, 3));
}
