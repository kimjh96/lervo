//! How a resident process ended, reported for the session host's diagnostics log (session-host
//! protocol, "Privacy and failure"). The watch also reaps the process, and ends one the session
//! host let go that does not end on its own.

use std::process::ExitStatus;
use std::sync::Arc;
use std::time::{Duration, Instant};

use lervo_session_core::ports::CoreReport;
use tokio::process::Child;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

use crate::sinks::Sinks;

/// How long a process that lost its input may take to end on its own. It records the turn usage
/// it still holds first, trying a failed batch up to three times a second apart.
const EXIT_GRACE: Duration = Duration::from_secs(10);
/// How long the watch waits for the reader after the process ended. The reader ends with the
/// process's output, which a child of the process can hold open.
const READER_GRACE: Duration = Duration::from_secs(1);

/// How the reader of a process's responses ended.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Ended {
    /// The requests that waited for an answer and failed with the process.
    pub(crate) in_flight: usize,
    /// The reader stopped on a message it could not accept, not at the end of the output.
    pub(crate) broken: bool,
}

/// One resident process as its watch sees it.
pub(crate) struct Watched {
    pub(crate) child: Child,
    pub(crate) pid: Option<u32>,
    pub(crate) generation: u64,
    pub(crate) started: Instant,
    pub(crate) reader: JoinHandle<Ended>,
    /// Resolves when the session host lets the process go, with whether the link to it still
    /// worked then. A process let go while it worked was not lost: it drained after a CLI
    /// upgrade, or never became current.
    pub(crate) released: oneshot::Receiver<bool>,
    pub(crate) sinks: Arc<Sinks>,
}

/// Waits for the process to end and reports `core.exited`. A process the session host let go has
/// `EXIT_GRACE` to end on its own and is killed after it.
pub(crate) async fn watch(mut watched: Watched) {
    let mut released = None;
    let mut killed = false;
    let status = tokio::select! {
        biased;
        status = watched.child.wait() => status,
        working = &mut watched.released => {
            released = Some(working.unwrap_or(true));
            match tokio::time::timeout(EXIT_GRACE, watched.child.wait()).await {
                Ok(status) => status,
                Err(_) => {
                    killed = true;
                    let _ = watched.child.kill().await;
                    watched.child.wait().await
                }
            }
        }
    };
    let ended = tokio::time::timeout(READER_GRACE, watched.reader)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
    let cause = if ended.broken {
        "link_broken"
    } else if killed {
        "killed"
    } else if released == Some(true) {
        "released"
    } else {
        "exited"
    };
    let (exit_code, signal) = status.ok().map_or((None, None), |status| how(&status));
    watched.sinks.report(CoreReport::CoreExited {
        pid: watched.pid,
        generation: watched.generation,
        exit_code,
        signal,
        uptime_ms: u64::try_from(watched.started.elapsed().as_millis()).unwrap_or(u64::MAX),
        in_flight: u64::try_from(ended.in_flight).unwrap_or(u64::MAX),
        cause,
    });
}

/// The exit code of a process that exited, or the signal that ended it.
fn how(status: &ExitStatus) -> (Option<i32>, Option<i32>) {
    #[cfg(unix)]
    let signal = std::os::unix::process::ExitStatusExt::signal(status);
    #[cfg(not(unix))]
    let signal = None;
    (status.code(), signal)
}
