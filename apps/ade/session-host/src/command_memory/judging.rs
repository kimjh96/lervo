//! The commands that are being judged, each by itself, and those nobody could judge.

use std::collections::{BTreeSet, HashMap};
use std::future::Future;

use lervo_session_stream::family::Large;
use tokio::task::{Id, JoinSet};

/// Each command is known by its first process. A command is large only from a sixteenth of the
/// computer's memory, so few are judged at a time.
#[derive(Default)]
pub(super) struct Judging {
    tasks: JoinSet<bool>,
    /// Those whose judgement, or the end that followed it, still runs, by the task that does it.
    running: HashMap<Id, u32>,
    /// Those whose last judgement could not tell what they take.
    unmeasured: BTreeSet<u32>,
}

impl Judging {
    /// Those of `large`, all large commands of a look, that are not being judged or ended already.
    pub(super) fn unjudged(&mut self, mut large: Vec<Large>) -> Vec<Large> {
        let commands: BTreeSet<u32> = large.iter().map(|large| large.command).collect();
        self.unmeasured.retain(|command| commands.contains(command));
        let running: BTreeSet<u32> = self.running.values().copied().collect();
        large.retain(|large| !running.contains(&large.command));
        large
    }

    /// Runs `settled`, which judges `command` and returns whether somebody could tell what it takes.
    pub(super) fn begin(
        &mut self,
        command: u32,
        settled: impl Future<Output = bool> + Send + 'static,
    ) {
        let task = self.tasks.spawn(settled);
        self.running.insert(task.id(), command);
    }

    /// Whether the last judgement of some command could not tell what it takes.
    pub(super) fn unmeasured(&self) -> bool {
        !self.unmeasured.is_empty()
    }

    /// Waits until one judgement is over, for ever while none runs. Nothing is lost when the wait
    /// is given up.
    pub(super) async fn one_settled(&mut self) {
        let (task, measured) = match self.tasks.join_next_with_id().await {
            Some(Ok(settled)) => settled,
            // A judgement that failed told nothing, and the command may be judged again.
            Some(Err(failed)) => (failed.id(), false),
            None => return std::future::pending().await,
        };
        let Some(command) = self.running.remove(&task) else {
            return;
        };
        if measured {
            self.unmeasured.remove(&command);
        } else {
            self.unmeasured.insert(command);
        }
    }
}
