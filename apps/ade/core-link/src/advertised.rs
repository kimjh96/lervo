//! What each resident process advertises (ADE core link, "Requests and responses"): the commands
//! and fields its last `workspace.list` named, in `commands` and in the `laterCommands` that older
//! session hosts ignore. A process that has not answered one yet has
//! advertised nothing, so the link asks the process running now before it decides that a decoder
//! opens unnamed or that a command is unsupported.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use lervo_session_core::ports::{Failure, FailureCode};
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Map, Value, json};

use crate::{CoreLink, failures};

/// The names a core added after `commands` held as many as older session hosts accept.
const LATER_COMMANDS: &str = "laterCommands";

/// Moves a workspace list's later names into its `commands`, the one list the interface reads. An
/// interface so hides what a session host that does not know the later names would refuse.
pub(crate) fn name_together(result: &mut Map<String, Value>) {
    let Some(Value::Array(later)) = result.remove(LATER_COMMANDS) else {
        return;
    };
    let commands = result
        .entry("commands")
        .or_insert_with(|| Value::Array(Vec::new()));
    if let Value::Array(commands) = commands {
        commands.extend(later);
    }
}

/// The record of what the resident processes advertised, and the asking that fills it.
#[derive(Default)]
pub(crate) struct Advertisements {
    /// The commands each running resident process named in its last workspace list, by
    /// generation.
    commands: Mutex<BTreeMap<u64, BTreeSet<String>>>,
    /// Taken while the process running now is asked, so the decoders that open together after a
    /// restart ask it once.
    learning: tokio::sync::Mutex<()>,
    /// How many askings have finished, so one that waited on a failed asking does not repeat it.
    asked: AtomicU64,
    /// The generation of the process whose last asking failed, and why.
    failed: Mutex<Option<(u64, Failure)>>,
}

/// Whether a caller asks a process that already failed an asking.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Ask {
    /// A stream decoder: it opens unnamed at once instead, so a process that does not answer
    /// its list delays one decoder once, and the check repairs the rest.
    Once,
    /// A command, which cannot go on without the answer, and the 15-second check.
    Again,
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

    /// The generation of the resident process running now, when it advertised `command`. It
    /// learns that process's commands first, so a record left by a process that ended, before
    /// the next one answered a workspace list, never pins a request to the ended one. `None`
    /// when the process running now did not advertise `command` or could not be asked.
    pub(crate) async fn current_advertiser_of(
        &self,
        command: &str,
        deadline: Duration,
    ) -> Option<u64> {
        self.learn_current(deadline, Ask::Once).await.ok()?;
        if !self.knows_current() {
            return None;
        }
        self.advertiser_of(command)
    }

    /// Makes the record describe the resident process running now: unless it already does, asks
    /// that process for `workspace.list`, starting one first when none runs.
    ///
    /// `deadline` bounds the whole call, the wait for another caller's asking included, so a
    /// caller never waits longer than its own deadline whatever deadline the asking in flight
    /// has. Callers that arrive together ask once. With `Ask::Once`, a process that already
    /// failed an asking is not asked or waited for at all, and a caller that waited on an asking
    /// that failed fails the same way. With `Ask::Again` such a caller asks again with what is
    /// left of its own deadline, which may be longer than the failed asking's.
    pub(crate) async fn learn_current(&self, deadline: Duration, ask: Ask) -> Result<(), Failure> {
        if self.knows_current() {
            return Ok(());
        }
        if ask == Ask::Once
            && let Some(failure) = self.failed_current()
        {
            return Err(failure);
        }
        let asked = self.advertised.asked.load(Ordering::Acquire);
        let began = Instant::now();
        let Ok(_learning) = tokio::time::timeout(deadline, self.advertised.learning.lock()).await
        else {
            return Err(Failure::new(FailureCode::ApplicationTimeout));
        };
        if self.knows_current() {
            return Ok(());
        }
        if ask == Ask::Once
            && self.advertised.asked.load(Ordering::Acquire) != asked
            && let Some(failure) = self.failed_current()
        {
            return Err(failure);
        }
        let remaining = deadline.saturating_sub(began.elapsed());
        let learned = self.refresh_advertised(None, remaining).await;
        self.advertised.asked.fetch_add(1, Ordering::AcqRel);
        let failed = learned
            .as_ref()
            .err()
            .map(|failure| (self.link.current_generation(), failure.clone()));
        *self.failed() = failed;
        learned
    }

    fn failed(&self) -> MutexGuard<'_, Option<(u64, Failure)>> {
        self.advertised
            .failed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Why the last asking of the process running now failed, while that process still runs. A
    /// process that ended is asked again, because asking is what starts the next one.
    fn failed_current(&self) -> Option<Failure> {
        let current = self.link.current_generation();
        self.failed()
            .as_ref()
            .filter(|(generation, _)| *generation == current && self.link.runs(current))
            .map(|(_, failure)| failure.clone())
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
            | CoreLinkResponse::TranscriptPageResponse(_)
            | CoreLinkResponse::CoreChangedMessage(_)
            | CoreLinkResponse::CoreTurnsMessage(_)
            | CoreLinkResponse::CoreNoticesMessage(_) => {
                Err(Failure::new(FailureCode::ApplicationFailed))
            }
        }
    }

    /// Records the commands a workspace list named, and asks a process that named
    /// `changes.watch` or `turns.watch` for what it sends on its own. An older core names
    /// none. A process's first list also says that the core answers.
    pub(crate) fn record_advertised(&self, generation: u64, result: &Map<String, Value>) {
        let commands = ["commands", LATER_COMMANDS]
            .iter()
            .filter_map(|names| result.get(*names).and_then(Value::as_array))
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect();
        let mut advertised = self.commands();
        // Only running processes' records stay, so the map is as small as the processes.
        advertised.retain(|recorded, _| *recorded == generation || self.link.runs(*recorded));
        let first = advertised.insert(generation, commands).is_none();
        drop(advertised);
        if first {
            self.link.calls().reached();
        }
        self.watch_changes(generation);
        self.watch_turns(generation);
    }
}

#[cfg(test)]
mod tests {
    // A failing setup step should stop the test at once, so this test module may unwrap.
    #![allow(clippy::unwrap_used)]

    use std::time::{Duration, Instant};

    use lervo_session_core::ports::FailureCode;

    use super::Ask;
    use crate::CoreLink;

    /// A stand-in that never answers `workspace.list`.
    fn mute() -> CoreLink {
        let program = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
        CoreLink::new(program, vec!["mute-rooms".to_owned()]).unwrap()
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn waits_for_anothers_asking_no_longer_than_its_own_deadline() {
        // The 15-second check and commands ask with longer deadlines than a decoder has. Before,
        // a decoder that arrived meanwhile waited for the whole asking in flight.
        let core = mute();
        let asking = core.clone();
        let long = tokio::spawn(async move {
            asking
                .learn_current(Duration::from_secs(3), Ask::Again)
                .await
        });
        tokio::time::sleep(Duration::from_millis(200)).await;
        let began = Instant::now();
        let short = core
            .learn_current(Duration::from_millis(300), Ask::Again)
            .await;
        assert_eq!(short.unwrap_err().code, FailureCode::ApplicationTimeout);
        assert!(began.elapsed() < Duration::from_millis(1500));

        // Once the asking failed, a decoder neither asks that process again nor waits for an
        // asking of it, and a caller that must know still asks.
        assert_eq!(
            long.await.unwrap().unwrap_err().code,
            FailureCode::ApplicationTimeout
        );
        let checking = core.clone();
        let check = tokio::spawn(async move {
            checking
                .learn_current(Duration::from_secs(2), Ask::Again)
                .await
        });
        tokio::time::sleep(Duration::from_millis(200)).await;
        let began = Instant::now();
        let decoder = core.learn_current(Duration::from_secs(30), Ask::Once).await;
        assert_eq!(decoder.unwrap_err().code, FailureCode::ApplicationTimeout);
        assert!(began.elapsed() < Duration::from_millis(500));
        assert!(check.await.unwrap().is_err());
    }
}
