//! Whether the resident core still runs the `lervo` installed now. Hosts upgrade the CLI beneath
//! a running session host, so it asks the core at an interval and the watch tells every watching
//! interface when the answer changes (session-host protocol, "Replacing an older session host").

use std::sync::Weak;
use std::time::Duration;

use lervo_session_core::ports::Core;
use tokio::time::MissedTickBehavior;

use crate::host::Host;

/// How often the core is asked. An answer stats the executable, so it costs a few system calls.
const CHECK_INTERVAL: Duration = Duration::from_secs(15);

/// Asks `host`'s core at each interval whether it is outdated and reports the answer to the
/// watch, which passes on only changes. It ends with the host.
pub(crate) async fn follow<C: Core>(host: Weak<Host<C>>) {
    let mut interval = tokio::time::interval(CHECK_INTERVAL);
    interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        interval.tick().await;
        // Held only for the check, so the host ends when it stops serving.
        let Some(host) = host.upgrade() else { return };
        host.watch.core(host.core.outdated().await);
    }
}
