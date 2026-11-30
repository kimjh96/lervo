//! What each resident process advertises (ADE core link, "Requests and responses"): the commands
//! and fields its last `workspace.list` named. A process that has not answered one yet has
//! advertised nothing, so the link asks the process running now before it decides that a decoder
//! opens unnamed or that a command is unsupported.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use lervo_session_core::ports::{Failure, FailureCode};
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Map, Value, json};

use crate::{CoreLink, failures};

/// The record of what the resident processes advertised, and the asking that fills it.
#[derive(Default)]
pub(crate) struct Advertisements {
    /// The commands each running resident process named in its last workspace list, by
    /// generation.
    commands: Mutex<BTreeMap<u64, BTreeSet<String>>>,
    /// Taken while the process running now is asked, so the decoders that open together after a
    /// restart ask it once. It holds why the last asking failed, if it did.
    learning: tokio::sync::Mutex<Option<Failure>>,
    /// How many askings have finished, so one that waited on a failed asking does not repeat it.
    asked: AtomicU64,
}

impl CoreLink {
    fn commands(&self) -> MutexGuard<'_, BTreeMap<u64, BTreeSet<String>>> {
        self.advertised
            .commands
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// The generation of the newest resident process that advertised anything, when it advertised
    /// `command`. New work goes by it, so a command a newer process stopped advertising is never
    /// sent on an older one's word.
    pub(crate) fn advertiser_of(&self, command: &str) -> Option<u64> {
        self.commands()
            .last_key_value()
            .filter(|(_, commands)| commands.contains(command))
            .map(|(generation, _)| *generation)
    }

    /// Whether the resident process of `generation` advertised `command`: a stream decoder asks
    /// about its own process, which may be draining.
    pub(crate) fn advertised_by(&self, generation: u64, command: &str) -> bool {
        self.commands()
            .get(&generation)
            .is_some_and(|commands| commands.contains(command))
    }

    /// The newest generation whose commands are recorded, if any.
    pub(crate) fn advertised_generation(&self) -> Option<u64> {
        self.commands()
            .last_key_value()
            .map(|(generation, _)| *generation)
    }

    /// Whether the record describes the resident process that new work goes to now. It does not
    /// after that process ended, before a process started since has answered a workspace list,
    /// and before the first process started.
    pub(crate) fn knows_current(&self) -> bool {
        let current = self.link.current_generation();
        self.link.runs(current) && self.advertised_generation() == Some(current)
    }

    /// Makes the record describe the resident process running now: unless it already does, asks
    /// that process for `workspace.list` within `deadline`, starting one first when none runs.
    /// Callers that arrive together ask once, and one that waited on an asking that failed fails
    /// the same way instead of asking again, so a process that cannot answer delays each of them
    /// by one deadline at most.
    pub(crate) async fn learn_current(&self, deadline: Duration) -> Result<(), Failure> {
        if self.knows_current() {
            return Ok(());
        }
        let asked = self.advertised.asked.load(Ordering::Acquire);
        let mut failed = self.advertised.learning.lock().await;
        if self.knows_current() {
            return Ok(());
        }
        if self.advertised.asked.load(Ordering::Acquire) != asked
            && let Some(failure) = failed.clone()
        {
            return Err(failure);
        }
        let learned = self.refresh_advertised(None, deadline).await;
        self.advertised.asked.fetch_add(1, Ordering::AcqRel);
        *failed = learned.clone().err();
        learned
    }

    /// Asks the resident process of `generation`, or the one running now when `None`, for its
    /// workspace list, only to record what it advertises. A failure leaves the record as it was.
    pub(crate) async fn refresh_advertised(
        &self,
        generation: Option<u64>,
        deadline: Duration,
    ) -> Result<(), Failure> {
        let request = json!({
            "kind": "core.command",
            "command": "workspace.list",
            "arguments": {},
        });
        let (response, answered_by) = self.ask_on(request, deadline, generation, false).await?;
        match response {
            CoreLinkResponse::CoreResultResponse(response) => {
                self.link
                    .codec()
                    .validate_result("workspace.list", &response.result)
                    .map_err(|_| failures::result_invalid())?;
                self.record_advertised(answered_by, &response.result);
                Ok(())
            }
            CoreLinkResponse::CoreFailedResponse(response) => {
                Err(failures::from_core(&response.code, None))
            }
            CoreLinkResponse::DecoderDecodedResponse(_)
            | CoreLinkResponse::TranscriptPageResponse(_) => {
                Err(Failure::new(FailureCode::ApplicationFailed))
            }
        }
    }

    /// Records the commands a workspace list named. An older core names none.
    pub(crate) fn record_advertised(&self, generation: u64, result: &Map<String, Value>) {
        let commands = result
            .get("commands")
            .and_then(Value::as_array)
            .map(|commands| {
                commands
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let mut advertised = self.commands();
        // Only running processes' records stay, so the map is as small as the processes.
        advertised.retain(|recorded, _| *recorded == generation || self.link.runs(*recorded));
        advertised.insert(generation, commands);
    }
}
