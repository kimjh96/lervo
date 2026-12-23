//! What a native session does apart from its conversation: the turn's activity between its items,
//! and the work the provider left running (ADE core link, "Requests and responses"). Neither is a
//! conversation item or a status change, so neither makes the session look busy.

use serde::{Deserialize, Serialize};

/// What the session's turn does between its visible items.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TurnActivity {
    /// The turn runs, and nothing more specific was observed.
    Working,
    Thinking,
    /// The provider waits for the model's reply to start.
    Waiting,
    Compacting,
    Retrying {
        attempt: u64,
        max_attempts: Option<u64>,
        delay_ms: Option<u64>,
    },
}

/// What kind of work a background task is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BackgroundKind {
    Command,
    Subagent,
    Monitor,
    Other,
}

/// One task the provider runs in the background, as its last report named it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundTask {
    pub id: String,
    pub kind: BackgroundKind,
    /// The provider's own words. It goes to the interface and is never written to a record.
    pub description: String,
    /// When the decoder first saw the task.
    pub started_at_ms: u64,
}

/// How many background tasks of each kind ran, without what they were.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BackgroundCounts {
    pub command: u64,
    pub subagent: u64,
    pub monitor: u64,
    pub other: u64,
}

impl BackgroundCounts {
    #[must_use]
    pub fn of(tasks: &[BackgroundTask]) -> Self {
        let mut counts = Self::default();
        for task in tasks {
            match task.kind {
                BackgroundKind::Command => counts.command += 1,
                BackgroundKind::Subagent => counts.subagent += 1,
                BackgroundKind::Monitor => counts.monitor += 1,
                BackgroundKind::Other => counts.other += 1,
            }
        }
        counts
    }
}

/// The session's activity and background work as the session host shows them.
///
/// - The activity shows while a turn runs, or while a compaction runs outside one, and is
///   forgotten when the decoder opens again: the new decoder starts over, so an old `Compacting`
///   or `Retrying` would otherwise stay until the next change.
/// - The background work stays across a decoder's reopening, since the provider still runs it and
///   reports again only when it changes. It is unconfirmed once output may have been lost, as a
///   partial line is when the resident process restarts.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Signals {
    activity: Option<TurnActivity>,
    background: Option<Vec<BackgroundTask>>,
    unconfirmed: bool,
}

impl Signals {
    /// Records the turn's activity; true when it changed.
    pub fn activity(&mut self, activity: TurnActivity) -> bool {
        let changed = self.activity.as_ref() != Some(&activity);
        self.activity = Some(activity);
        changed
    }

    /// Records the provider's latest report of its background work; true when it changed.
    pub fn background(&mut self, tasks: Vec<BackgroundTask>) -> bool {
        let changed = self.unconfirmed || self.background.as_ref() != Some(&tasks);
        self.background = Some(tasks);
        self.unconfirmed = false;
        changed
    }

    /// The decoder opened again, after output was `lost` or not; true when what shows changed.
    pub fn reopened(&mut self, lost: bool) -> bool {
        let mut changed = self.activity.take().is_some();
        if lost && self.background.is_some() && !self.unconfirmed {
            self.unconfirmed = true;
            changed = true;
        }
        changed
    }

    /// The activity to show while the session's status is `working` or not.
    #[must_use]
    pub fn shown_activity(&self, working: bool) -> Option<&TurnActivity> {
        self.activity
            .as_ref()
            .filter(|activity| working || **activity == TurnActivity::Compacting)
    }

    /// The background work to show, and whether it is unconfirmed; none before any report.
    #[must_use]
    pub fn shown_background(&self) -> Option<(&[BackgroundTask], bool)> {
        self.background
            .as_deref()
            .map(|tasks| (tasks, self.unconfirmed))
    }

    /// Whether the provider runs work in the background, as far as the session host knows.
    #[must_use]
    pub fn runs_background(&self) -> bool {
        self.background
            .as_ref()
            .is_some_and(|tasks| !tasks.is_empty())
    }

    /// The counts to report when the session ends; none when no report was ever observed, or when
    /// the last one is unconfirmed.
    #[must_use]
    pub fn exit_counts(&self) -> Option<BackgroundCounts> {
        if self.unconfirmed {
            return None;
        }
        self.background.as_deref().map(BackgroundCounts::of)
    }

    /// Whether the work it names may already have ended: output was lost since the report, and
    /// that output may have been the report that the work ended.
    #[must_use]
    pub fn runs_unconfirmed(&self) -> bool {
        self.unconfirmed && self.runs_background()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(kind: BackgroundKind) -> BackgroundTask {
        BackgroundTask {
            id: "b1".to_owned(),
            kind,
            description: "pnpm test --watch".to_owned(),
            started_at_ms: 1,
        }
    }

    #[test]
    fn shows_activity_only_in_a_turn_or_a_compaction() {
        let mut signals = Signals::default();
        assert!(signals.activity(TurnActivity::Thinking));
        assert!(!signals.activity(TurnActivity::Thinking));
        assert_eq!(signals.shown_activity(true), Some(&TurnActivity::Thinking));
        // A resting session's last activity never shows.
        assert_eq!(signals.shown_activity(false), None);
        signals.activity(TurnActivity::Compacting);
        assert_eq!(
            signals.shown_activity(false),
            Some(&TurnActivity::Compacting)
        );
    }

    #[test]
    fn forgets_the_activity_and_keeps_the_background_when_the_decoder_opens_again() {
        let mut signals = Signals::default();
        assert!(!signals.reopened(true));
        signals.activity(TurnActivity::Retrying {
            attempt: 2,
            max_attempts: Some(10),
            delay_ms: None,
        });
        signals.background(vec![task(BackgroundKind::Command)]);
        assert!(signals.reopened(false));
        assert_eq!(signals.shown_activity(true), None);
        assert_eq!(
            signals.shown_background(),
            Some((&[task(BackgroundKind::Command)][..], false))
        );
        assert!(signals.reopened(true));
        assert_eq!(
            signals.shown_background(),
            Some((&[task(BackgroundKind::Command)][..], true))
        );
        assert!(signals.runs_unconfirmed());
        // Unconfirmed counts never reach the exit report, which records what still ran.
        assert_eq!(signals.exit_counts(), None);
        // The next report confirms it again, even with the same tasks.
        assert!(signals.background(vec![task(BackgroundKind::Command)]));
        assert_eq!(
            signals.shown_background().map(|(_, stale)| stale),
            Some(false)
        );
    }

    #[test]
    fn counts_the_background_work_only_once_it_was_reported() {
        let mut signals = Signals::default();
        assert_eq!(signals.exit_counts(), None);
        assert!(!signals.runs_background());
        signals.background(vec![
            task(BackgroundKind::Command),
            task(BackgroundKind::Subagent),
            task(BackgroundKind::Command),
        ]);
        assert!(signals.runs_background());
        assert_eq!(
            signals.exit_counts(),
            Some(BackgroundCounts {
                command: 2,
                subagent: 1,
                monitor: 0,
                other: 0
            })
        );
        signals.background(Vec::new());
        assert!(!signals.runs_background());
        assert_eq!(signals.exit_counts(), Some(BackgroundCounts::default()));
    }
}
