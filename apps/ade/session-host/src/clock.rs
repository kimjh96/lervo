//! The wall clock, as the protocol's times are written.

use std::time::{SystemTime, UNIX_EPOCH};

/// Milliseconds since 1970, or 0 for a clock set before it.
pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
        })
}
