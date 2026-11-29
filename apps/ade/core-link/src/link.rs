//! The resident processes and where each request goes (ADE core link, "Transport").
//!
//! One process is current: new requests and newly opened stream decoders go to it. When the
//! installed `lervo` changes, a process from the new executable becomes current and the old one
//! drains: it answers only the decoders that hold it, in the middle of a turn or a line, and ends
//! once none does and no request waits on it.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use lervo_session_protocol::core_link::{CoreLinkCodec, CoreLinkResponse};
use serde_json::Value;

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
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Followed {
    /// The current process runs the installed executable, or none runs.
    Current,
    /// A process of this generation became current, and the one before drains.
    Swapped(u64),
    /// The installed executable could not start, so the outdated process stays current.
    Outdated,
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

    /// A stream decoder entered a turn or a partial line on the process of `generation`, which
    /// must stay until it settles.
    pub fn hold(&self, generation: u64) {
        if let Some(process) = self.residents().find(generation) {
            process.hold();
        }
    }

    /// A stream decoder settled, or ended while it held the process of `generation`. A draining
    /// process that nothing holds or waits on then ends.
    pub fn release(&self, generation: u64) {
        let mut residents = self.residents();
        if let Some(process) = residents.find(generation) {
            process.release();
        }
        residents.retire_idle();
    }

    /// When the current process runs an executable other than the installed one, starts the
    /// installed one as current and lets the old one drain. When it cannot start, the old process
    /// stays current. Without a running process nothing happens: the next request starts the
    /// installed one.
    pub fn follow(&self) -> Followed {
        let mut residents = self.residents();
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
        let Ok(fresh) = self.start(Some(installed)) else {
            return Followed::Outdated;
        };
        let generation = fresh.generation;
        if let Some(old) = residents.current.replace(Arc::new(fresh)) {
            residents.draining.push(old);
        }
        self.current.store(generation, Ordering::Release);
        residents.retire_idle();
        Followed::Swapped(generation)
    }

    /// Sends `request` with a fresh `id` along `route` and waits up to `deadline` for its answer,
    /// with the generation of the process that answered. With `refresh`, a `Current` request
    /// first follows the installed executable.
    pub async fn request(
        &self,
        mut request: serde_json::Map<String, Value>,
        deadline: Duration,
        route: Route,
        refresh: bool,
    ) -> Result<(CoreLinkResponse, u64), LinkError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        request.insert("id".to_owned(), Value::from(id));
        let line = Value::Object(request).to_string();
        if refresh && route == Route::Current {
            let _ = self.follow();
        }
        let process = self.route(route)?;
        let answer = process.send(id, line).await.ok_or(LinkError::Unavailable)?;
        let answered = match tokio::time::timeout(deadline, answer).await {
            Ok(Ok(response)) => Ok((response, process.generation)),
            Ok(Err(_)) => Err(LinkError::Unavailable),
            Err(_) => {
                // A late answer finds no entry and is dropped, so the table stays as large as
                // the requests in flight.
                process.forget(id);
                Err(LinkError::Timeout)
            }
        };
        drop(process);
        self.residents().retire_idle();
        answered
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
        let link = Link::new(
            program.display().to_string(),
            vec!["current".to_owned()],
            CoreLinkCodec::new().unwrap(),
        );
        let ask = |route| link.request(list(), Duration::from_secs(10), route, false);
        let (_, first) = ask(Route::Current).await.unwrap();
        link.hold(first);
        let mut text = std::fs::read_to_string(&program).unwrap();
        text.push_str("# upgraded\n");
        std::fs::write(&program, text).unwrap();
        assert_eq!(link.follow(), Followed::Swapped(first + 1));
        assert!(link.runs(first), "a held process drains");
        // A request pinned to a generation keeps the documented meaning: only while current.
        assert!(matches!(
            ask(Route::Only(first)).await,
            Err(LinkError::Replaced)
        ));
        assert!(ask(Route::Holder(first)).await.is_ok());
        let (_, answered) = ask(Route::Current).await.unwrap();
        assert_eq!(answered, first + 1);
        link.release(first);
        assert!(!link.runs(first), "a settled draining process ends");
        assert!(matches!(
            ask(Route::Holder(first)).await,
            Err(LinkError::Replaced)
        ));
        assert_eq!(link.follow(), Followed::Current);
    }
}
