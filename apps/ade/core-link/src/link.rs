//! The resident processes and where each request goes (ADE core link, "Transport").
//!
//! One process is current: new requests and newly opened stream decoders go to it. When the
//! installed `lervo` changes, a process from the new executable becomes current and the old one
//! drains: it answers only the decoders that hold it, in the middle of a turn, and ends
//! once none does and no request waits on it. A new process becomes current only after it
//! answered, so an executable that starts but cannot serve leaves the old one current.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use lervo_session_protocol::core_link::{CoreLinkCodec, CoreLinkResponse};
use serde_json::{Map, Value};

use crate::calls::{Calls, Unasked};
use crate::changes::Changes;
use crate::process::Process;
use crate::program::{ProgramIdentity, identify};
use crate::sinks::Sinks;

mod follow;

pub use follow::Followed;

/// How long a request that starts following the installed executable waits for the new process
/// before the current one answers it. A new process that never answers, or one slow to start,
/// then delays no request longer than this (#794).
pub(crate) const SWAP_WAIT: Duration = Duration::from_secs(2);

/// Why a request got no answer.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum LinkError {
    #[error("core_link_unavailable")]
    Unavailable,
    #[error("core_link_timeout")]
    Timeout,
    /// The resident process a request was meant for takes no new work: it ended, or a newer one
    /// replaced it.
    #[error("core_link_replaced")]
    Replaced,
}

/// Which resident process a request goes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    /// The current process, started first when none runs.
    Current,
    /// Only the process of this generation, and only while it is current.
    Only(u64),
    /// The process of this generation while it runs, current or draining: a stream decoder's own
    /// process, which keeps its state.
    Holder(u64),
}

/// Keeps the process of `generation` running while it lives, current or draining. A stream
/// decoder takes one before each request to its own process, so the process cannot end between
/// the answer that opens a turn and the decoder holding it for that turn.
pub(crate) struct Pin {
    link: Arc<Link>,
    pub(crate) generation: u64,
    /// Whether the pin holds a decoder's turn rather than one request; `core.swapped` counts
    /// only these as `held`.
    turn: bool,
}

impl Pin {
    /// The same pin, now holding the decoder's turn.
    pub(crate) fn for_turn(mut self) -> Self {
        if !self.turn {
            if let Some(process) = self.link.residents().find(self.generation) {
                process.hold_turn();
            }
            self.turn = true;
        }
        self
    }
}

impl Drop for Pin {
    fn drop(&mut self) {
        self.link.release(self.generation, self.turn);
    }
}

#[derive(Default)]
struct Residents {
    current: Option<Arc<Process>>,
    /// Older processes that decoders still hold, oldest first.
    draining: Vec<Arc<Process>>,
}

impl Residents {
    fn find(&self, generation: u64) -> Option<&Arc<Process>> {
        self.current
            .iter()
            .chain(&self.draining)
            .find(|process| process.generation == generation)
    }

    /// Lets every draining process go that has ended or that nothing holds or waits on.
    fn retire_idle(&mut self) {
        self.draining
            .retain(|process| process.is_alive() && !process.is_idle());
    }
}

/// The resident Lervo processes, started on the first request and again after the current one
/// exits. When the installed `lervo` changes, new work moves to a process from it at once, and
/// the old one ends when the turns it holds have finished.
pub struct Link {
    program: String,
    arguments: Vec<String>,
    codec: Arc<CoreLinkCodec>,
    /// Where each process's end and standard error go.
    sinks: Arc<Sinks>,
    residents: Mutex<Residents>,
    /// Held while following the installed executable, so one swap runs at a time.
    following: Arc<tokio::sync::Mutex<()>>,
    /// The current process's generation, 0 before the first start.
    current: AtomicU64,
    next_id: AtomicU64,
    started: AtomicU64,
    /// Where every resident process reports what it sends unasked.
    unasked: Unasked,
}

impl Link {
    pub fn new(
        program: String,
        arguments: Vec<String>,
        codec: CoreLinkCodec,
        sinks: Arc<Sinks>,
    ) -> Self {
        Self {
            program,
            arguments,
            codec: Arc::new(codec),
            sinks,
            residents: Mutex::new(Residents::default()),
            following: Arc::new(tokio::sync::Mutex::new(())),
            current: AtomicU64::new(0),
            next_id: AtomicU64::new(1),
            started: AtomicU64::new(0),
            unasked: Unasked::default(),
        }
    }

    /// The list changes the resident processes report, and their listener.
    pub(crate) fn changes(&self) -> &Changes {
        &self.unasked.changes
    }

    /// The turns the resident processes send, and their listener.
    pub(crate) fn calls(&self) -> &Calls {
        &self.unasked.calls
    }

    /// The codec that validates the resident processes' responses.
    pub fn codec(&self) -> &CoreLinkCodec {
        &self.codec
    }

    /// The generation new work goes to, 0 before the first start.
    pub fn current_generation(&self) -> u64 {
        self.current.load(Ordering::Acquire)
    }

    /// Whether the process of `generation` still runs, current or draining.
    pub fn runs(&self, generation: u64) -> bool {
        self.residents()
            .find(generation)
            .is_some_and(|process| process.is_alive())
    }

    /// Holds the process of `generation` until the pin drops, or `None` when it no longer runs.
    pub(crate) fn pin(self: &Arc<Self>, generation: u64) -> Option<Pin> {
        let residents = self.residents();
        let process = residents
            .find(generation)
            .filter(|process| process.is_alive())?;
        process.hold();
        Some(Pin {
            link: Arc::clone(self),
            generation,
            turn: false,
        })
    }

    /// A pin on the process of `generation` dropped. A draining process that nothing holds or
    /// waits on then ends.
    fn release(&self, generation: u64, turn: bool) {
        let mut residents = self.residents();
        if let Some(process) = residents.find(generation) {
            process.release(turn);
        }
        residents.retire_idle();
    }

    /// Sends `request` along `route` and waits up to `deadline` for its answer, with the
    /// generation of the process that answered. With `refresh`, a `Current` request first follows
    /// the installed executable. It waits for the new process at most [`SWAP_WAIT`]: the swap goes
    /// on by itself up to `deadline`, and the current process answers meanwhile (#794). While
    /// another caller already follows it, the request goes to the current process at once.
    pub async fn request(
        self: &Arc<Self>,
        request: Map<String, Value>,
        deadline: Duration,
        route: Route,
        refresh: bool,
    ) -> Result<(CoreLinkResponse, u64), LinkError> {
        if refresh
            && route == Route::Current
            && let Ok(following) = Arc::clone(&self.following).try_lock_owned()
        {
            let link = Arc::clone(self);
            let swap = tokio::spawn(async move {
                let _following = following;
                link.swap(deadline).await
            });
            // A handle dropped when the wait ends leaves the swap running.
            let _ = tokio::time::timeout(deadline.min(SWAP_WAIT), swap).await;
        }
        let process = self.route(route)?;
        let answered = self
            .exchange(&process, request, deadline)
            .await
            .map(|response| (response, process.generation));
        drop(process);
        self.residents().retire_idle();
        answered
    }

    /// Sends `request` with a fresh `id` to `process` and waits up to `deadline` for its answer.
    async fn exchange(
        &self,
        process: &Process,
        mut request: Map<String, Value>,
        deadline: Duration,
    ) -> Result<CoreLinkResponse, LinkError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        request.insert("id".to_owned(), Value::from(id));
        let line = Value::Object(request).to_string();
        let answer = process.send(id, line).await.ok_or(LinkError::Unavailable)?;
        match tokio::time::timeout(deadline, answer).await {
            Ok(Ok(response)) => Ok(response),
            Ok(Err(_)) => Err(LinkError::Unavailable),
            Err(_) => {
                // A late answer finds no entry and is dropped, so the table stays as large as
                // the requests in flight.
                process.forget(id);
                Err(LinkError::Timeout)
            }
        }
    }

    fn route(&self, route: Route) -> Result<Arc<Process>, LinkError> {
        let mut residents = self.residents();
        let wanted = match route {
            Route::Current => {
                if let Some(process) = residents.current.as_ref().filter(|p| p.is_alive()) {
                    return Ok(Arc::clone(process));
                }
                // The ended process's decoders lost their state with it, so none drains.
                let fresh = Arc::new(
                    self.start(identify(&self.program))
                        .map_err(|_| LinkError::Unavailable)?,
                );
                self.current.store(fresh.generation, Ordering::Release);
                residents.current = Some(Arc::clone(&fresh));
                return Ok(fresh);
            }
            Route::Only(generation) => residents
                .current
                .as_ref()
                .filter(|process| process.generation == generation),
            Route::Holder(generation) => residents.find(generation),
        };
        wanted
            .filter(|process| process.is_alive())
            .map(Arc::clone)
            .ok_or(LinkError::Replaced)
    }

    fn start(&self, identity: Option<ProgramIdentity>) -> std::io::Result<Process> {
        let generation = self.started.fetch_add(1, Ordering::Relaxed) + 1;
        Process::start(
            &self.program,
            &self.arguments,
            Arc::clone(&self.codec),
            generation,
            identity,
            &self.sinks,
            self.unasked.clone(),
        )
    }

    fn residents(&self) -> MutexGuard<'_, Residents> {
        self.residents
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    // A failing setup step should stop the test at once, so this test module may unwrap.
    #![allow(clippy::unwrap_used)]

    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use lervo_session_core::ports::CoreReport;
    use lervo_session_protocol::core_link::CoreLinkCodec;
    use serde_json::{Map, Value, json};

    use super::{Followed, Link, LinkError, Route};
    use crate::sinks::Sinks;

    fn list() -> Map<String, Value> {
        let Value::Object(request) = json!({
            "kind": "core.command",
            "command": "workspace.list",
            "arguments": {},
        }) else {
            unreachable!()
        };
        request
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn keeps_a_pinned_request_off_a_draining_process_but_serves_its_holders() {
        let directory =
            std::env::temp_dir().join(format!("lervo-link-pinned-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let program = directory.join("lervo");
        std::fs::copy(
            format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR")),
            &program,
        )
        .unwrap();
        let sinks = Arc::new(Sinks::default());
        let reported = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&reported);
        sinks.report_to(Arc::new(move |report| sink.lock().unwrap().push(report)));
        let link = Arc::new(Link::new(
            program.display().to_string(),
            vec!["current".to_owned()],
            CoreLinkCodec::new().unwrap(),
            sinks,
        ));
        let deadline = Duration::from_secs(10);
        let ask = |route| link.request(list(), deadline, route, false);
        let (_, first) = ask(Route::Current).await.unwrap();
        let pin = link.pin(first).unwrap().for_turn();
        // A decoder's request pin, taken in a turn or outside one, is not a turn of its own.
        let request = link.pin(first).unwrap();
        let upgrade = || {
            let mut text = std::fs::read_to_string(&program).unwrap();
            text.push_str("# upgraded\n");
            std::fs::write(&program, text).unwrap();
        };
        upgrade();
        assert!(matches!(
            link.follow(deadline).await,
            Followed::Swapped(generation, _) if generation == first + 1
        ));
        assert!(link.runs(first), "a held process drains");
        drop(request);
        assert!(link.runs(first), "the turn still holds it");
        // The log says why the old process still runs: one decoder's turn holds it.
        let swapped = || -> Vec<_> {
            reported
                .lock()
                .unwrap()
                .iter()
                .filter(|report| matches!(report, CoreReport::CoreSwapped { .. }))
                .cloned()
                .collect()
        };
        assert_eq!(
            swapped(),
            [CoreReport::CoreSwapped {
                generation: first + 1,
                replaced: first,
                held: 1,
                waiting: 0,
            }]
        );
        // A request pinned to a generation keeps the documented meaning: only while current.
        assert!(matches!(
            ask(Route::Only(first)).await,
            Err(LinkError::Replaced)
        ));
        assert!(ask(Route::Holder(first)).await.is_ok());
        let (_, answered) = ask(Route::Current).await.unwrap();
        assert_eq!(answered, first + 1);
        drop(pin);
        assert!(!link.runs(first), "a settled draining process ends");
        assert!(matches!(
            ask(Route::Holder(first)).await,
            Err(LinkError::Replaced)
        ));
        assert!(link.pin(first).is_none(), "an ended process takes no pin");
        assert_eq!(link.follow(deadline).await, Followed::Current);
        // A request pin alone, with no turn, keeps the process until it drops but holds no turn.
        let request = link.pin(first + 1).unwrap();
        upgrade();
        assert!(matches!(
            link.follow(deadline).await,
            Followed::Swapped(generation, _) if generation == first + 2
        ));
        assert_eq!(
            swapped().last(),
            Some(&CoreReport::CoreSwapped {
                generation: first + 2,
                replaced: first + 1,
                held: 0,
                waiting: 0,
            })
        );
        assert!(link.runs(first + 1), "a pinned request drains");
        drop(request);
        assert!(!link.runs(first + 1));
    }
}
