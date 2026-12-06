//! Following the installed executable (ADE core link, "Transport"): when the installed `lervo`
//! changes, a process from it becomes current once it has answered, and the old one drains.

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use lervo_session_core::ports::CoreReport;
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Map, Value, json};

use super::Link;
use crate::process::Process;
use crate::program::identify;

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

impl Link {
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
    pub(super) async fn swap(&self, deadline: Duration) -> Followed {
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
        let (held, pinned, waiting) = {
            let mut residents = self.residents();
            if residents.current.as_ref().map(|p| p.generation) != Some(outdated) {
                // The outdated process ended meanwhile, and a request started the installed one.
                return Followed::Current;
            }
            let load = residents.current.replace(Arc::new(fresh)).map(|old| {
                let load = old.load();
                residents.draining.push(old);
                load
            });
            self.current.store(generation, Ordering::Release);
            residents.retire_idle();
            load.unwrap_or_default()
        };
        // Without this entry, an old process that a long turn holds looks like one left behind.
        self.sinks.report(CoreReport::CoreSwapped {
            generation,
            replaced: outdated,
            held,
            pinned,
            waiting,
        });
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
}
