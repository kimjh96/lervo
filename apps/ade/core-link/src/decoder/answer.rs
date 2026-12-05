//! What a decoded answer carries, in the domain's terms: its events, its deliveries, and what the
//! provider does apart from them (ADE core link, "Requests and responses").

use lervo_session_core::ports::{Decoded, Failure, FailureCode};
use lervo_session_core::signals::{BackgroundKind, BackgroundTask, TurnActivity};
use lervo_session_core::transcript::{Content, Input};
use lervo_session_protocol::core_link::{
    BackgroundTask as WireTask, BackgroundTaskKind, DecoderDecodedResponse,
    TurnActivity as WireActivity, TurnActivityVariant0State,
};

use crate::events;

/// The answer's events in order, then its deliveries, the background work, and the turn's
/// activity, and the input it answered the provider with.
pub(super) fn decoded(response: DecoderDecodedResponse) -> (Vec<Decoded>, Option<String>) {
    let mut decoded: Vec<Decoded> = response.events.into_iter().map(events::decoded).collect();
    decoded.extend(response.deliveries.into_iter().map(events::delivery));
    if let Some(background) = response.background {
        decoded.push(Decoded::Background(
            background.tasks.into_iter().map(task).collect(),
        ));
    }
    if let Some(activity) = response.activity {
        decoded.push(Decoded::Activity(self::activity(activity)));
    }
    (decoded, response.input.map(|input| input.to_string()))
}

fn activity(activity: WireActivity) -> TurnActivity {
    match activity {
        WireActivity::Variant0 { state } => match state {
            TurnActivityVariant0State::Working => TurnActivity::Working,
            TurnActivityVariant0State::Thinking => TurnActivity::Thinking,
            TurnActivityVariant0State::Waiting => TurnActivity::Waiting,
            TurnActivityVariant0State::Compacting => TurnActivity::Compacting,
        },
        WireActivity::Variant1 {
            attempt,
            max_attempts,
            delay_ms,
            ..
        } => TurnActivity::Retrying {
            attempt: attempt.get(),
            max_attempts: max_attempts.map(std::num::NonZeroU64::get),
            delay_ms: delay_ms.and_then(|delay| u64::try_from(delay).ok()),
        },
    }
}

fn task(task: WireTask) -> BackgroundTask {
    BackgroundTask {
        id: task.id.to_string(),
        kind: match task.kind {
            BackgroundTaskKind::Command => BackgroundKind::Command,
            BackgroundTaskKind::Subagent => BackgroundKind::Subagent,
            BackgroundTaskKind::Monitor => BackgroundKind::Monitor,
            BackgroundTaskKind::Other => BackgroundKind::Other,
        },
        description: task.description.to_string(),
        started_at_ms: task.started_at_ms.0,
    }
}

/// The notice that replaces decoded events when the core cannot decode, so the user sees why.
pub(super) fn unavailable(failure: &Failure) -> Decoded {
    let code = match failure.code {
        FailureCode::ApplicationUnavailable => "core_link_unavailable",
        _ => "core_decoding_failed",
    };
    Decoded::Conversation(Input::Item {
        content: Content::LervoNotice {
            code: code.to_owned(),
            parameters: Default::default(),
        },
        created_at_ms: now_ms(),
    })
}

pub(super) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}
