use std::mem::MaybeUninit;

/// CPU time of a process since it began, in milliseconds.
#[derive(Clone, Copy, Default)]
pub(crate) struct Cpu {
    /// Time its threads ran.
    pub ran: f64,
    /// Time its threads were ready to run and had no CPU.
    pub waited: f64,
}

impl Cpu {
    pub(crate) fn since(self, before: Self) -> Self {
        Self {
            ran: self.ran - before.ran,
            waited: self.waited - before.waited,
        }
    }
}

/// Milliseconds in one tick of the kernel's clock, which its counters are kept in.
#[allow(
    deprecated,
    reason = "libc points to a crate this one call does not need"
)]
pub(crate) fn tick_ms() -> f64 {
    let mut base = libc::mach_timebase_info { numer: 0, denom: 0 };
    #[allow(unsafe_code, reason = "the kernel's clock has no safe binding")]
    // SAFETY: the call fills the structure it is given and keeps no reference to it.
    let answered = unsafe { libc::mach_timebase_info(&raw mut base) };
    if answered != 0 || base.denom == 0 {
        return 0.0;
    }
    f64::from(base.numer) / f64::from(base.denom) / 1e6
}

/// Reads what process `pid` has used, or none once it is gone.
#[allow(
    clippy::cast_precision_loss,
    reason = "a process would run for decades before a tick is lost"
)]
pub(crate) fn read(pid: i32, tick_ms: f64) -> Option<Cpu> {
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
    use super::{read, tick_ms};

    #[test]
    fn counts_the_time_this_process_ran() {
        let pid = i32::try_from(std::process::id()).unwrap_or_default();
        let before = read(pid, tick_ms()).map(|cpu| cpu.ran);
        let until = std::time::Instant::now() + std::time::Duration::from_millis(30);
        while std::time::Instant::now() < until {}
        let after = read(pid, tick_ms()).map(|cpu| cpu.ran);
        assert!(
            before
                .zip(after)
                .is_some_and(|(before, after)| after > before)
        );
        assert!(read(-1, tick_ms()).is_none());
    }
}
