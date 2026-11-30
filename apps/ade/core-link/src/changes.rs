//! Where the resident processes' list changes go (core-link protocol, "List changes"): the
//! session host's listener, and which process's word it takes.

use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::Instant;

use lervo_session_core::ports::{ChangeSink, ListChange};

use crate::watching::Watching;

/// The listener for list changes, and the resident process that watches for it. Every resident
/// process shares it, so a process that drains after a CLI upgrade and still watches is not
/// heard beside the one that replaced it.
#[derive(Default)]
pub(crate) struct Changes {
    /// Set once, by the session host.
    sink: OnceLock<ChangeSink>,
    watching: Mutex<Watching>,
}

impl Changes {
    /// Sends list changes to `sink` from now on. Only the first sink is kept.
    pub(crate) fn listen(&self, sink: ChangeSink) {
        let _ = self.sink.set(sink);
    }

    /// Whether anything hears list changes; without a listener nothing is watched or revived.
    pub(crate) fn listening(&self) -> bool {
        self.sink.get().is_some()
    }

    /// Whether to ask the resident process of `generation` to watch the interface's lists:
    /// once per process, and only when something listens.
    pub(crate) fn ask(&self, generation: u64) -> bool {
        self.listening() && self.watching().ask(generation)
    }

    /// Records whether the process of `generation` watches. Once it does, every list reloads:
    /// a change before the watch ran went unseen.
    pub(crate) fn answered(&self, generation: u64, armed: bool) {
        if self.watching().answered(generation, armed, Instant::now()) {
            self.every_list();
        }
    }

    /// Passes on a change the process of `generation` reported, when it is the one asked last.
    pub(crate) fn heard(&self, generation: u64, change: ListChange) {
        if self.watching().watches(generation) {
            self.report(change);
        }
    }

    /// The process of `generation` ended. When its watch had settled, what the interface shows
    /// may go stale unseen, so every list reloads and the next process watches.
    pub(crate) fn ended(&self, generation: u64) {
        if self.watching().ended(generation, Instant::now()) {
            self.every_list();
        }
    }

    /// Reports every list as changed: what the interface loaded may be stale or missing.
    pub(crate) fn every_list(&self) {
        self.report(ListChange::Workspaces);
        self.report(ListChange::Agents(None));
    }

    fn report(&self, change: ListChange) {
        if let Some(sink) = self.sink.get() {
            sink(change);
        }
    }

    fn watching(&self) -> std::sync::MutexGuard<'_, Watching> {
        self.watching.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    // A failing setup step should stop the test at once, so this test module may unwrap.
    #![allow(clippy::unwrap_used)]

    use std::sync::{Arc, Mutex};

    use lervo_session_core::ports::ListChange;

    use super::Changes;

    #[test]
    fn hears_only_the_process_asked_last_and_nothing_without_a_listener() {
        let silent = Changes::default();
        assert!(!silent.ask(1), "nothing listens, so nothing is asked");
        silent.every_list();

        let changes = Changes::default();
        let heard = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&heard);
        changes.listen(Box::new(move |change| sink.lock().unwrap().push(change)));
        assert!(changes.ask(1));
        changes.answered(1, true);
        changes.heard(1, ListChange::Agents(Some("prj_1".to_owned())));
        // A newer process took over; the old one drains and still watches.
        assert!(changes.ask(2));
        changes.heard(1, ListChange::Workspaces);
        changes.ended(1);
        changes.answered(2, true);
        changes.heard(2, ListChange::Workspaces);
        assert_eq!(
            *heard.lock().unwrap(),
            [
                ListChange::Workspaces,
                ListChange::Agents(None),
                ListChange::Agents(Some("prj_1".to_owned())),
                ListChange::Workspaces,
                ListChange::Agents(None),
                ListChange::Workspaces,
            ]
        );
    }
}
