//! The protocol's form of a session's activity and background work, for `session.status` (ADE
//! session-host protocol, "Session status").

use std::num::NonZeroU64;

use lervo_session_core::signals::{BackgroundKind, BackgroundTask, Signals, TurnActivity};
use lervo_session_protocol::{
    BackgroundTask as WireTask, BackgroundTaskKind, EpochMilliseconds, SessionBackground,
    TurnActivity as WireActivity, TurnActivityVariant0State, TurnActivityVariant1State,
};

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
    fn carries_a_compaction_outside_a_turn() {
        let mut signals = Signals::default();
        signals.activity(TurnActivity::Compacting);
        assert_eq!(
            status(&signals, SessionStatus::Idle)["activity"],
            json!({"state": "compacting"})
        );
    }
}
