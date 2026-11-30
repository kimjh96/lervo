//! The resident core follows the `lervo` installed now. Hosts upgrade the CLI beneath a running
//! session host, so it asks the core at an interval to move new work to the installed executable.
//! When that cannot start, the watch tells every watching interface, which offers a restart
//! (session-host protocol, "Restarting for an outdated resident core").

use std::sync::Weak;
use std::time::Duration;

use lervo_session_core::ports::Core;
use tokio::time::MissedTickBehavior;

use crate::host::Host;

/// How often the core is asked. An answer stats the executable, so it costs a few system calls;
/// a swap starts within this long of an install.
const CHECK_INTERVAL: Duration = Duration::from_secs(15);

/// Asks `host`'s core at each interval to follow the installed executable and reports whether it
/// is still outdated to the watch, which passes on only changes. It ends with the host.
pub(crate) async fn follow<C: Core>(host: Weak<Host<C>>) {
    let mut interval = tokio::time::interval(CHECK_INTERVAL);
    interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        interval.tick().await;
        // Held only for the check, so the host ends when it stops serving.
        let Some(host) = host.upgrade() else { return };
        host.watch.core(host.core.follow_install().await);
    }
}
