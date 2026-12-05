//! The protocol's form of a session's activity and background work, for `session.status` (ADE
//! session-host protocol, "Session status"), and how long the work keeps the session running.

use std::num::NonZeroU64;
use std::time::Duration;

use lervo_session_core::signals::{BackgroundKind, BackgroundTask, Signals, TurnActivity};
use lervo_session_protocol::{
    BackgroundTask as WireTask, BackgroundTaskKind, EpochMilliseconds, SessionBackground,
    TurnActivity as WireActivity, TurnActivityVariant0State, TurnActivityVariant1State,
};

/// How long background work keeps a session from resting once its last report is unconfirmed
/// (ADE sessions, "Idle sessions"). The output lost on the way may have been the report that the
/// work ended, and a session kept for it forever would hold its provider's memory forever.
pub(crate) const UNCONFIRMED_HOLD: Duration = Duration::from_secs(30 * 60);

/// How long background work keeps a session from resting at most, from when its newest task
/// started running, confirmed or not. Agents left commands that wait on a pull request running
/// for hours, and 22 of 24 Claude processes sat idle for two hours holding 3.3 to 6.1 GB (Sena,
/// pli_80d8cda5); the product owner chose that a resting agent's provider ends and resumes with
/// its next work.
pub(crate) const BACKGROUND_HOLD: Duration = Duration::from_secs(30 * 60);

/// Whether a session's background work keeps it from resting, and whether its provider still said
/// it runs work, from its signals and from when the work started and became unconfirmed. The clock
/// is the caller's.
#[derive(Debug, Default)]
pub(crate) struct BackgroundHold {
    /// When the newest of the running tasks was first reported.
    running_since: Option<tokio::time::Instant>,
    /// The IDs of the tasks the last report named.
    tasks: std::collections::BTreeSet<String>,
    unconfirmed_since: Option<tokio::time::Instant>,
}

impl BackgroundHold {
    /// Follows `signals` after a change, at `now`. A task the last report did not name starts the
    /// limit again, so work an agent starts while other work runs has its own 30 minutes (Orin).
    pub(crate) fn follow(&mut self, signals: &Signals, now: tokio::time::Instant) {
        let tasks: std::collections::BTreeSet<String> = signals
            .shown_background()
            .map(|(tasks, _)| tasks.iter().map(|task| task.id.clone()).collect())
            .unwrap_or_default();
        if tasks.is_empty() {
            self.running_since = None;
        } else if self.running_since.is_none() || !tasks.is_subset(&self.tasks) {
            self.running_since = Some(now);
        }
        self.tasks = tasks;
        if signals.runs_unconfirmed() {
            self.unconfirmed_since.get_or_insert(now);
        } else {
            self.unconfirmed_since = None;
        }
    }

    /// Whether the work keeps the session from resting at `now`: until `BACKGROUND_HOLD` passed
    /// since its newest task started, and unconfirmed work until `UNCONFIRMED_HOLD` passed,
    /// whichever is first.
    pub(crate) fn holds(&self, signals: &Signals, now: tokio::time::Instant) -> bool {
        signals.runs_background() && self.deadline().is_none_or(|deadline| now < deadline)
    }

    /// Whether the provider's report still says it runs work at `now`: confirmed work always, and
    /// unconfirmed work until `UNCONFIRMED_HOLD` passed. An ended provider may have left it
    /// running.
    pub(crate) fn reported(&self, signals: &Signals, now: tokio::time::Instant) -> bool {
        signals.runs_background()
            && self
                .unconfirmed_since
                .is_none_or(|since| now < since + UNCONFIRMED_HOLD)
    }

    /// When the work stops keeping the session from resting, while it does.
    pub(crate) fn deadline(&self) -> Option<tokio::time::Instant> {
        let unconfirmed = self.unconfirmed_since.map(|since| since + UNCONFIRMED_HOLD);
        let running = self.running_since.map(|since| since + BACKGROUND_HOLD);
        match (unconfirmed, running) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }
}

/// The activity and the background work a status message carries: none for a session that
/// ended, the activity only while it works or compacts, and the work once the provider reported it.
pub(crate) fn shown(
    signals: &Signals,
    working: bool,
    ended: bool,
) -> (Option<WireActivity>, Option<SessionBackground>) {
    if ended {
        return (None, None);
    }
    let activity = signals.shown_activity(working).map(activity);
    let background = signals
        .shown_background()
        .map(|(tasks, unconfirmed)| SessionBackground {
            tasks: tasks.iter().filter_map(task).collect(),
            unconfirmed: unconfirmed.then_some(true),
        });
    (activity, background)
}

fn activity(activity: &TurnActivity) -> WireActivity {
    let state = match activity {
        TurnActivity::Working => TurnActivityVariant0State::Working,
        TurnActivity::Thinking => TurnActivityVariant0State::Thinking,
        TurnActivity::Waiting => TurnActivityVariant0State::Waiting,
        TurnActivity::Compacting => TurnActivityVariant0State::Compacting,
        TurnActivity::Retrying {
            attempt,
            max_attempts,
            delay_ms,
        } => {
            return WireActivity::Variant1 {
                attempt: NonZeroU64::new(*attempt).unwrap_or(NonZeroU64::MIN),
                delay_ms: delay_ms.and_then(|delay| i64::try_from(delay).ok()),
                max_attempts: max_attempts.and_then(NonZeroU64::new),
                state: TurnActivityVariant1State::Retrying,
            };
        }
    };
    WireActivity::Variant0 { state }
}

/// The task as the protocol carries it; one that breaks its bounds is left out, as the core never
/// sends one.
fn task(task: &BackgroundTask) -> Option<WireTask> {
    Some(WireTask {
        id: task.id.as_str().try_into().ok()?,
        kind: match task.kind {
            BackgroundKind::Command => BackgroundTaskKind::Command,
            BackgroundKind::Subagent => BackgroundTaskKind::Subagent,
            BackgroundKind::Monitor => BackgroundTaskKind::Monitor,
            BackgroundKind::Other => BackgroundTaskKind::Other,
        },
        description: task.description.as_str().try_into().ok()?,
        started_at_ms: EpochMilliseconds(task.started_at_ms),
    })
}

#[cfg(test)]
mod tests {
    use std::num::NonZeroU64;

    use lervo_session_core::signals::{BackgroundKind, BackgroundTask, Signals, TurnActivity};
    use lervo_session_core::status::{EndReason, SessionStatus};
    use lervo_session_protocol::{HostMessage, Identifier};
    use serde_json::{Value, json};

    use crate::messages;

    fn status(signals: &Signals, status: SessionStatus) -> Value {
        let session = Identifier::try_from("ses_1").unwrap_or_else(|_| unreachable!());
        let HostMessage::SessionStatusMessage(message) =
            messages::status(&session, NonZeroU64::MIN, status, signals)
        else {
            unreachable!()
        };
        serde_json::to_value(message).unwrap_or_default()
    }

    #[test]
    fn carries_the_activity_while_working_and_the_background_work_until_the_end() {
        let mut signals = Signals::default();
        // Nothing observed yet: the status carries neither, as from a core that reports neither.
        let nothing = status(&signals, SessionStatus::Working);
        assert_eq!(nothing.get("activity"), None);
        assert_eq!(nothing.get("background"), None);

        signals.activity(TurnActivity::Retrying {
            attempt: 4,
            max_attempts: Some(10),
            delay_ms: Some(30_000),
        });
        signals.background(vec![BackgroundTask {
            id: "b1".to_owned(),
            kind: BackgroundKind::Monitor,
            description: "Wait for the benchmark".to_owned(),
            started_at_ms: 7,
        }]);
        let working = status(&signals, SessionStatus::Working);
        assert_eq!(
            working["activity"],
            json!({"state": "retrying", "attempt": 4, "maxAttempts": 10, "delayMs": 30000})
        );
        let tasks = json!([{
            "id": "b1",
            "kind": "monitor",
            "description": "Wait for the benchmark",
            "startedAtMs": 7
        }]);
        assert_eq!(working["background"], json!({ "tasks": tasks }));

        // A resting session's last activity never shows; its background work does.
        let idle = status(&signals, SessionStatus::Idle);
        assert_eq!(idle.get("activity"), None);
        assert_eq!(idle["background"], json!({ "tasks": tasks }));

        // Output lost on the way leaves the work unconfirmed.
        signals.reopened(true);
        let reopened = status(&signals, SessionStatus::Working);
        assert_eq!(reopened.get("activity"), None);
        assert_eq!(
            reopened["background"],
            json!({ "tasks": tasks, "unconfirmed": true })
        );

        let ended = status(&signals, SessionStatus::Ended(EndReason::Completed));
        assert_eq!(ended.get("activity"), None);
        assert_eq!(ended.get("background"), None);
    }

    #[test]
    fn keeps_a_session_from_resting_for_its_background_work_only_for_a_while() {
        use super::{BACKGROUND_HOLD, BackgroundHold, UNCONFIRMED_HOLD};
        let start = tokio::time::Instant::now();
        let mut signals = Signals::default();
        let mut hold = BackgroundHold::default();
        hold.follow(&signals, start);
        assert!(!hold.holds(&signals, start));
        signals.background(vec![BackgroundTask {
            id: "b1".to_owned(),
            kind: BackgroundKind::Command,
            description: "Watch CI".to_owned(),
            started_at_ms: 1,
        }]);
        hold.follow(&signals, start);
        // Confirmed work keeps the session running for a while from its start, not for good, so a
        // command left waiting on a pull request no longer holds its provider's memory for hours
        // (pli_80d8cda5); the provider still says it runs work.
        assert_eq!(hold.deadline(), Some(start + BACKGROUND_HOLD));
        assert!(hold.holds(&signals, start + BACKGROUND_HOLD / 2));
        assert!(!hold.holds(&signals, start + BACKGROUND_HOLD));
        assert!(hold.reported(&signals, start + BACKGROUND_HOLD * 4));
        // A later report of the same work does not move the limit.
        hold.follow(&signals, start + BACKGROUND_HOLD / 2);
        assert_eq!(hold.deadline(), Some(start + BACKGROUND_HOLD));
        // Work started while it runs has its own limit, from its start (Orin).
        let later = start + BACKGROUND_HOLD * 5 / 6;
        let mut both = Signals::default();
        both.background(vec![
            BackgroundTask {
                id: "b1".to_owned(),
                kind: BackgroundKind::Command,
                description: "Watch CI".to_owned(),
                started_at_ms: 1,
            },
            BackgroundTask {
                id: "b2".to_owned(),
                kind: BackgroundKind::Command,
                description: "Run the tests".to_owned(),
                started_at_ms: 2,
            },
        ]);
        let mut added = BackgroundHold::default();
        added.follow(&signals, start);
        added.follow(&both, later);
        assert_eq!(added.deadline(), Some(later + BACKGROUND_HOLD));
        assert!(added.holds(&both, start + BACKGROUND_HOLD));
        // The first task ending moves nothing: the newest still started then.
        let mut left = Signals::default();
        left.background(vec![BackgroundTask {
            id: "b2".to_owned(),
            kind: BackgroundKind::Command,
            description: "Run the tests".to_owned(),
            started_at_ms: 2,
        }]);
        added.follow(&left, later + BACKGROUND_HOLD / 2);
        assert_eq!(added.deadline(), Some(later + BACKGROUND_HOLD));

        // The line lost on the way may have said the work ended: the provider is not believed to
        // run it once `UNCONFIRMED_HOLD` passed since.
        let lost = start + BACKGROUND_HOLD / 2;
        signals.reopened(true);
        hold.follow(&signals, lost);
        assert_eq!(hold.deadline(), Some(start + BACKGROUND_HOLD));
        assert!(hold.reported(&signals, lost + UNCONFIRMED_HOLD / 2));
        assert!(!hold.reported(&signals, lost + UNCONFIRMED_HOLD));

        // Work that ended holds nothing, and work that starts again counts from its start.
        signals.background(Vec::new());
        hold.follow(&signals, start + BACKGROUND_HOLD);
        assert_eq!(hold.deadline(), None);
        assert!(!hold.holds(&signals, start + BACKGROUND_HOLD));
    }

    #[test]
    fn carries_a_compaction_outside_a_turn() {
        let mut signals = Signals::default();
        signals.activity(TurnActivity::Compacting);
        assert_eq!(
            status(&signals, SessionStatus::Idle)["activity"],
            json!({"state": "compacting"})
        );
    }
}
