//! The resident processes and where each request goes (ADE core link, "Transport").
//!
//! One process is current: new requests and newly opened stream decoders go to it. When the
//! installed `lervo` changes, a process from the new executable becomes current and the old one
//! drains: it answers only the decoders that hold it, in the middle of a turn or a line, and ends
//! once none does and no request waits on it. A new process becomes current only after it
//! answered, so an executable that starts but cannot serve leaves the old one current.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use lervo_session_protocol::core_link::{CoreLinkCodec, CoreLinkResponse};
use serde_json::{Map, Value, json};

use crate::process::Process;
use crate::program::{ProgramIdentity, identify};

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

/// What following the installed executable did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Followed {
    /// The current process runs the installed executable, or none runs.
    Current,
    /// A process of this generation answered with this valid workspace list and became current,
    /// and the one before drains.
    Swapped(u64, Map<String, Value>),
    /// The installed executable could not start or did not answer, so the outdated process stays
    /// current.
    Outdated,
}

/// Keeps the process of `generation` running while it lives, current or draining. A stream
/// decoder takes one before each request to its own process, so the process cannot end between
/// the answer that opens a turn or a line and the decoder holding it for that turn or line.
pub(crate) struct Pin {
    link: Arc<Link>,
    pub(crate) generation: u64,
}

impl Drop for Pin {
    fn drop(&mut self) {
        self.link.release(self.generation);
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
    residents: Mutex<Residents>,
    /// Held while following the installed executable, so one swap runs at a time.
    following: tokio::sync::Mutex<()>,
    /// The current process's generation, 0 before the first start.
    current: AtomicU64,
    next_id: AtomicU64,
    started: AtomicU64,
}

impl Link {
    pub fn new(program: String, arguments: Vec<String>, codec: CoreLinkCodec) -> Self {
        Self {
            program,
            arguments,
            codec: Arc::new(codec),
            residents: Mutex::new(Residents::default()),
            following: tokio::sync::Mutex::new(()),
            current: AtomicU64::new(0),
            next_id: AtomicU64::new(1),
            started: AtomicU64::new(0),
        }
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
        })
    }

    /// A pin on the process of `generation` dropped. A draining process that nothing holds or
    /// waits on then ends.
    fn release(&self, generation: u64) {
        let mut residents = self.residents();
        if let Some(process) = residents.find(generation) {
            process.release();
        }
        residents.retire_idle();
    }

    /// Follows the installed executable (`swap`), after any swap already in progress ends.
    pub async fn follow(&self, deadline: Duration) -> Followed {
        let _following = self.following.lock().await;
        self.swap(deadline).await
    }

    /// When the current process runs an executable other than the installed one, starts the
    /// installed one and asks it for `workspace.list`, waiting up to `deadline`. Only a valid
    /// answer makes it current and lets the old one drain; otherwise the new process ends and the
    /// old one stays current. Without a running process nothing happens: the next request starts
    /// the installed one. The caller holds `following`, so one swap runs at a time.
    async fn swap(&self, deadline: Duration) -> Followed {
        let (installed, outdated) = {
            let residents = self.residents();
            let Some(current) = residents.current.as_ref().filter(|p| p.is_alive()) else {
                return Followed::Current;
            };
            // An executable that cannot be identified, as on Windows, is never outdated.
            let Some(installed) = identify(&self.program) else {
                return Followed::Current;
            };
            if current.identity.as_ref() == Some(&installed) {
                return Followed::Current;
            }
            (installed, current.generation)
        };
        let Ok(fresh) = self.start(Some(installed)) else {
            return Followed::Outdated;
        };
        // An executable that starts and exits at once, as during an unfinished install, fails
        // here, and dropping the process closes its input.
        let Some(result) = self.introduce(&fresh, deadline).await else {
            return Followed::Outdated;
        };
        let generation = fresh.generation;
        let mut residents = self.residents();
        if residents.current.as_ref().map(|p| p.generation) != Some(outdated) {
            // The outdated process ended meanwhile, and a request started the installed one.
            return Followed::Current;
        }
        if let Some(old) = residents.current.replace(Arc::new(fresh)) {
            residents.draining.push(old);
        }
        self.current.store(generation, Ordering::Release);
        residents.retire_idle();
        Followed::Swapped(generation, result)
    }

    /// The valid `workspace.list` result of a process not yet current, or `None` when it gave
    /// none in time.
    async fn introduce(&self, process: &Process, deadline: Duration) -> Option<Map<String, Value>> {
        let Value::Object(request) = json!({
            "kind": "core.command",
            "command": "workspace.list",
            "arguments": {},
        }) else {
            return None;
        };
        let Ok(CoreLinkResponse::CoreResultResponse(response)) =
            self.exchange(process, request, deadline).await
        else {
            return None;
        };
        self.codec
            .validate_result("workspace.list", &response.result)
            .is_ok()
            .then_some(response.result)
    }

    /// Sends `request` along `route` and waits up to `deadline` for its answer, with the
    /// generation of the process that answered. With `refresh`, a `Current` request first follows
    /// the installed executable, waiting up to `deadline` for a new process to answer. While
    /// another caller already follows it, the request goes to the current process at once: a new
    /// process that never answers delays only the caller that started it.
    pub async fn request(
        &self,
        request: Map<String, Value>,
        deadline: Duration,
        route: Route,
        refresh: bool,
    ) -> Result<(CoreLinkResponse, u64), LinkError> {
        if refresh
            && route == Route::Current
            && let Ok(_following) = self.following.try_lock()
        {
            let _ = self.swap(deadline).await;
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

    use std::sync::Arc;
    use std::time::Duration;

    use lervo_session_protocol::core_link::CoreLinkCodec;
    use serde_json::{Map, Value, json};

    use super::{Followed, Link, LinkError, Route};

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
        let link = Arc::new(Link::new(
            program.display().to_string(),
            vec!["current".to_owned()],
            CoreLinkCodec::new().unwrap(),
        ));
        let deadline = Duration::from_secs(10);
        let ask = |route| link.request(list(), deadline, route, false);
        let (_, first) = ask(Route::Current).await.unwrap();
        let pin = link.pin(first).unwrap();
        let mut text = std::fs::read_to_string(&program).unwrap();
        text.push_str("# upgraded\n");
        std::fs::write(&program, text).unwrap();
        assert!(matches!(
            link.follow(deadline).await,
            Followed::Swapped(generation, _) if generation == first + 1
        ));
        assert!(link.runs(first), "a held process drains");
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
    }
}
