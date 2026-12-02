//! Ending a native session's provider: asked first, killed once it takes too long.

use std::pin::Pin;
use std::time::Duration;

use lervo_session_stream::StreamProcess;
use tokio::time::Sleep;

/// How long a provider asked to end with SIGTERM may take to run its own shutdown, such as its
/// session-end hook, before the session host kills it. It stays below the lifecycle's 10-second
/// stop deadline, so a mode switch never times out on a slow hook; a hook cut short leaves the
/// end to the exit report.
const STOP_GRACE: Duration = Duration::from_secs(8);

/// Asks the provider to end with SIGTERM, so it runs its own shutdown, such as a session-end
/// hook, and arms the kill that follows `STOP_GRACE` later. A provider that cannot be signalled
/// is killed at once.
pub(super) async fn ask_to_end(
    process: &mut StreamProcess,
    kill: Pin<&mut Sleep>,
    armed: &mut bool,
) {
    if *armed {
        return;
    }
    if process.terminate().is_ok() {
        kill.reset(tokio::time::Instant::now() + STOP_GRACE);
        *armed = true;
    } else {
        let _ = process.kill().await;
    }
}
