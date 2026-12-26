use std::mem::MaybeUninit;

/// CPU time of a process since it began, in milliseconds.
#[derive(Clone, Copy)]
pub(crate) struct Cpu {
    /// Time its threads ran.
    pub ran: f64,
    /// Time its threads were ready to run and had no CPU.
    pub waited: f64,
}

/// What one process uses from one reading to the next.
pub(crate) struct Meter {
    pid: Option<i32>,
    last: Option<Cpu>,
}

impl Meter {
    pub(crate) fn of(pid: Option<i32>, tick_ms: Option<f64>) -> Self {
        Self {
            pid,
            last: read(pid, tick_ms),
        }
    }

    /// CPU time since the last reading, or none when either reading could not be made.
    pub(crate) fn spent(&mut self, tick_ms: Option<f64>) -> Option<Cpu> {
        let now = read(self.pid, tick_ms);
        let before = std::mem::replace(&mut self.last, now);
        now.zip(before).map(|(now, before)| Cpu {
            ran: now.ran - before.ran,
            waited: now.waited - before.waited,
        })
    }
}

/// Milliseconds in one tick of the kernel's clock, which its counters are kept in, if it tells.
#[allow(
    deprecated,
    reason = "libc points to a crate this one call does not need"
)]
pub(crate) fn tick_ms() -> Option<f64> {
    let mut base = libc::mach_timebase_info { numer: 0, denom: 0 };
    #[allow(unsafe_code, reason = "the kernel's clock has no safe binding")]
    // SAFETY: the call fills the structure it is given and keeps no reference to it.
    let answered = unsafe { libc::mach_timebase_info(&raw mut base) };
    if answered != 0 || base.denom == 0 {
        return None;
    }
    Some(f64::from(base.numer) / f64::from(base.denom) / 1e6)
}

/// Reads what process `pid` has used, or none when it is unknown or gone.
#[allow(
    clippy::cast_precision_loss,
    reason = "a process would run for decades before a tick is lost"
)]
fn read(pid: Option<i32>, tick_ms: Option<f64>) -> Option<Cpu> {
    let (pid, tick_ms) = pid.zip(tick_ms)?;
    let mut usage = MaybeUninit::<libc::rusage_info_v4>::zeroed();
    #[allow(unsafe_code, reason = "the kernel's counters have no safe binding")]
    // SAFETY: the kernel writes a `rusage_info_v4`, the flavor named, into a buffer of that type,
    // and every field is an integer, so the zeroed structure is valid even if it wrote nothing.
    let usage = unsafe {
        if libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V4, usage.as_mut_ptr().cast()) != 0 {
            return None;
        }
        usage.assume_init()
    };
    let ran = usage.ri_user_time + usage.ri_system_time;
    Some(Cpu {
        ran: ran as f64 * tick_ms,
        waited: usage.ri_runnable_time.saturating_sub(ran) as f64 * tick_ms,
    })
}

#[cfg(test)]
mod tests {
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
}
