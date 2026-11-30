//! What each running resident process advertised in its last workspace list (core-link
//! protocol, "Requests and responses"): the session host sends a newer command or request only
//! to a process that named it.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{MutexGuard, PoisonError};
use std::time::Duration;

use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Map, Value, json};

use crate::CoreLink;

/// The commands each running resident process named in its last workspace list, by generation.
pub(crate) type Advertised = BTreeMap<u64, BTreeSet<String>>;

impl CoreLink {
    pub(crate) fn advertised(&self) -> MutexGuard<'_, Advertised> {
        self.advertised
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// The generation of the newest resident process that advertised anything, when it advertised
    /// `command`. New work goes by it, so a command a newer process stopped advertising is never
    /// sent on an older one's word.
    pub(crate) fn advertiser_of(&self, command: &str) -> Option<u64> {
        self.advertised()
            .last_key_value()
            .filter(|(_, commands)| commands.contains(command))
            .map(|(generation, _)| *generation)
    }

    /// Whether the resident process of `generation` advertised `command`: a stream decoder asks
    /// about its own process, which may be draining.
    pub(crate) fn advertised_by(&self, generation: u64, command: &str) -> bool {
        self.advertised()
            .get(&generation)
            .is_some_and(|commands| commands.contains(command))
    }

    /// The newest generation whose commands are recorded, if any.
    pub(crate) fn advertised_generation(&self) -> Option<u64> {
        self.advertised()
            .last_key_value()
            .map(|(generation, _)| *generation)
    }

    /// Asks the resident process of `generation`, or the one running now when `None`, for its
    /// workspace list, only to record what it advertises, and says whether it did. A failure
    /// leaves the record as it was; the interface's next list retries.
    pub(crate) async fn refresh_advertised(
        &self,
        generation: Option<u64>,
        deadline: Duration,
    ) -> bool {
        let request = json!({
            "kind": "core.command",
            "command": "workspace.list",
            "arguments": {},
        });
        let Ok((CoreLinkResponse::CoreResultResponse(response), answered_by)) =
            self.ask_on(request, deadline, generation, false).await
        else {
            return false;
        };
        let valid = self
            .link
            .codec()
            .validate_result("workspace.list", &response.result)
            .is_ok();
        if valid {
            self.record_advertised(answered_by, &response.result);
        }
        valid
    }

    /// Records the commands a workspace list named, and asks a process that named
    /// `changes.watch` to watch the interface's lists. An older core names none.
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
        let mut advertised = self.advertised();
        // Only running processes' records stay, so the map is as small as the processes.
        advertised.retain(|recorded, _| *recorded == generation || self.link.runs(*recorded));
        advertised.insert(generation, commands);
        drop(advertised);
        self.watch_changes(generation);
    }
}
