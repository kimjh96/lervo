//! The resident core follows the `lervo` installed now. Hosts upgrade the CLI beneath a running
//! session host, so it asks the core at an interval to move new work to the installed executable.
//! When that cannot start, the watch tells every watching interface, which offers a restart
//! (session-host protocol, "Restarting for an outdated resident core"). At the same interval, the
//! session host follows its own installed executable (`successor`).

use std::sync::Weak;
use std::time::Duration;

use lervo_session_core::ports::Core;
use tokio::time::{Instant, MissedTickBehavior};

use crate::host::Host;
use crate::in_place::InPlace;
use crate::successor::Successor;

/// How often the core is asked and the session host's own executable is looked at. Each costs a
/// few system calls; a swap starts within this long of an install.
const CHECK_INTERVAL: Duration = Duration::from_secs(15);

/// Lets `successor`, when the session host has one, check its own installed executable at each
/// interval, then asks `host`'s core to follow the installed executable and reports whether it is
/// still outdated to the watch, which passes on only changes. A file that is settling is checked
/// again the moment it has stood `successor::SETTLED` rather than at the next interval. A new file
/// found while sessions run takes over through `in_place`. It ends with the host.
pub(crate) async fn follow<C: Core>(
    host: Weak<Host<C>>,
    mut successor: Option<Successor>,
    mut in_place: Option<InPlace>,
) {
    let mut interval = tokio::time::interval(CHECK_INTERVAL);
    interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        let settles = successor.as_ref().and_then(Successor::settles_at);
        let interval_due = tokio::select! {
            biased;
            _ = interval.tick() => true,
            () = settled(settles) => false,
        };
        // Held only for the checks, so the host ends when it stops serving.
        let Some(host) = host.upgrade() else { return };
        // Before the core is asked: a file is stamped when it is looked at, so how long the core
        // takes to answer neither delays a sighting nor counts toward how long a file stood.
        let mut next = None;
        if let Some(successor) = successor.as_mut() {
            next = successor
                .check(Instant::now(), || host.occupied(), &host.diagnostics)
                .await;
        }
        if interval_due {
            host.watch.core(host.core.follow_install().await);
        }
        // Last, so a try that takes its time holds up neither check above.
        if let (Some(in_place), Some(executable)) = (in_place.as_mut(), next) {
            in_place.attempt(&host, &executable).await;
        }
    }
}

/// Ends when a settling file has stood long enough, and never when none is settling.
async fn settled(at: Option<Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}
