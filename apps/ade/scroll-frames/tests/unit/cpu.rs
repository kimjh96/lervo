use super::{Meter, tick_ms};

fn this_process() -> Option<i32> {
    i32::try_from(std::process::id()).ok()
}

#[test]
fn counts_the_time_this_process_ran_since_the_last_reading() {
    let mut meter = Meter::of(this_process(), tick_ms());
    let until = std::time::Instant::now() + std::time::Duration::from_millis(30);
    while std::time::Instant::now() < until {}
    assert!(meter.spent(tick_ms()).is_some_and(|cpu| cpu.ran > 0.0));
}

#[test]
fn a_reading_that_could_not_be_made_is_unknown_and_not_zero() {
    assert!(Meter::of(None, tick_ms()).spent(tick_ms()).is_none());
    assert!(Meter::of(Some(-1), tick_ms()).spent(tick_ms()).is_none());
    let mut meter = Meter::of(this_process(), None);
    assert!(meter.spent(tick_ms()).is_none());
    assert!(meter.spent(tick_ms()).is_some());
}
