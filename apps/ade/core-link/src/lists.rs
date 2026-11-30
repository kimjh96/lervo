//! What the adapter does on its own so the interface's lists stay current (core-link protocol,
//! "List changes"): it asks each resident process to watch them, and asks an unreachable core
//! again until it answers.

use std::sync::{MutexGuard, PoisonError};
use std::time::Instant;

use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::json;

use crate::reviving::{self, Reviving};
use crate::{COMMAND_DEADLINE, CoreLink};

/// `changes.watch`, after which a resident process reports each list of the interface that
/// changes outside the link. An older process ends the link on it, so only one that advertised
/// it hears it.
const CHANGES_WATCH: &str = "changes.watch";

impl CoreLink {
    /// Asks the resident process of `generation` to report the lists that change outside the
    /// link, when it advertised that it can: once per process and without holding up the answer
    /// that advertised it. A process that refuses or ends first is asked again at its next
    /// advertisement.
    pub(crate) fn watch_changes(&self, generation: u64) {
        if !self.advertised_by(generation, CHANGES_WATCH) || !self.link.changes().ask(generation) {
            return;
        }
        let core = self.clone();
        tokio::spawn(async move {
            let asked = core
                .ask_on(
                    json!({"kind": CHANGES_WATCH}),
                    COMMAND_DEADLINE,
                    Some(generation),
                    false,
                )
                .await;
            let armed = matches!(asked, Ok((CoreLinkResponse::CoreResultResponse(_), _)));
            core.link.changes().answered(generation, armed);
        });
    }

    /// Asks an unreachable core again after each of the revival's waits, until it answers. The
    /// interface loaded its lists once and shows the failure, so nothing else would ask: on
    /// 2026-11-30 the first list after a session host restart failed while the resident process
    /// was starting, and the sidebar kept that failure. Once the core answers, every list is
    /// reported as changed, and the interface loads them again.
    pub(crate) fn revive(&self) {
        if !self.link.changes().listening() || !self.reviving().begin(Instant::now()) {
            return;
        }
        let core = self.clone();
        tokio::spawn(async move {
            let mut reached = false;
            for delay in reviving::DELAYS {
                tokio::time::sleep(delay).await;
                reached = core
                    .refresh_advertised(None, COMMAND_DEADLINE)
                    .await
                    .is_ok();
                if reached {
                    break;
                }
            }
            // Reported here even when the process watches: its watch answer reports too, but a
            // `changes.watch` that fails would otherwise leave the failed list on screen. The
            // interface folds repeated reports into one more load.
            if reached {
                core.link.changes().every_list();
            }
            core.reviving().end(reached, Instant::now());
        });
    }

    fn reviving(&self) -> MutexGuard<'_, Reviving> {
        self.reviving.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
