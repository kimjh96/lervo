//! Builders for the host messages the session host sends.

use std::num::NonZeroU64;

use lervo_session_core::signals::Signals;
use lervo_session_core::status::{EndReason, SessionStatus};
use lervo_session_protocol::{
    ApplicationResultMessage, ApplicationResultMessageKind, Code, ConversationAppendedMessage,
    ConversationAppendedMessageKind, ConversationDeltaMessage, ConversationDeltaMessageAppend,
    ConversationDeltaMessageKind, ConversationItem, ConversationMode as WireMode,
    ConversationPageMessage, ConversationPageMessageKind, HostMessage, Identifier, NoticeMessage,
    NoticeMessageKind, Parameters, ParametersKey, ParametersValue, ParametersValueString,
    RequestFailedMessage, RequestFailedMessageCode, RequestFailedMessageKind, Sequence,
    SessionInterruptedMessage, SessionInterruptedMessageKind, SessionOpenedMessage,
    SessionOpenedMessageKind, SessionResyncRequiredMessage, SessionResyncRequiredMessageKind,
    SessionSentMessage, SessionSentMessageKind, SessionStatusMessage,
    SessionStatusMessageEndReason, SessionStatusMessageKind, SessionStatusMessageStatus,
};
use serde_json::{Map, Value};

use lervo_session_core::ports::{ConversationMode, Failure, FailureCode, ListChange};

use crate::images::Held;

/// An identifier from a string the host or the core produced, or `None` if it breaks the format.
pub fn identifier(value: &str) -> Option<Identifier> {
    Identifier::try_from(value).ok()
}

/// The session's status, with what its turn does and the work it left running when known.
pub fn status(
    session: &Identifier,
    sequence: NonZeroU64,
    status: SessionStatus,
    signals: &Signals,
) -> HostMessage {
    let (activity, background) =
        crate::signals::shown(signals, status == SessionStatus::Working, status.is_ended());
    let (status, end_reason) = match status {
        SessionStatus::Starting => (SessionStatusMessageStatus::Starting, None),
        SessionStatus::Working => (SessionStatusMessageStatus::Working, None),
        SessionStatus::NeedsUser => (SessionStatusMessageStatus::NeedsUser, None),
        SessionStatus::Idle => (SessionStatusMessageStatus::Idle, None),
        SessionStatus::Ended(reason) => (
            SessionStatusMessageStatus::Ended,
            Some(match reason {
                EndReason::Completed => SessionStatusMessageEndReason::Completed,
                EndReason::Stopped => SessionStatusMessageEndReason::Stopped,
                EndReason::Failed => SessionStatusMessageEndReason::Failed,
                EndReason::ProviderExited => SessionStatusMessageEndReason::ProviderExited,
            }),
        ),
    };
    HostMessage::from(SessionStatusMessage {
        activity,
        background,
        end_reason,
        kind: SessionStatusMessageKind::SessionStatus,
        sequence: Sequence(sequence),
        session_id: session.clone(),
        status,
    })
}

/// The protocol's conversation mode for the domain's; the only place the session host maps it.
pub fn wire_mode(mode: ConversationMode) -> WireMode {
    match mode {
        ConversationMode::Native => WireMode::Native,
        ConversationMode::Cli => WireMode::Cli,
    }
}

/// The domain's conversation mode for the protocol's.
pub fn domain_mode(mode: WireMode) -> ConversationMode {
    match mode {
        WireMode::Native => ConversationMode::Native,
        WireMode::Cli => ConversationMode::Cli,
    }
}

pub fn opened(
    request: &Identifier,
    session: &Identifier,
    workspace: &Identifier,
    mode: ConversationMode,
    channel: NonZeroU64,
) -> HostMessage {
    HostMessage::from(SessionOpenedMessage {
        channel,
        conversation_mode: wire_mode(mode),
        kind: SessionOpenedMessageKind::SessionOpened,
        request_id: request.clone(),
        session_id: session.clone(),
        workspace_id: workspace.clone(),
    })
}

pub fn failed(request: &Identifier, code: RequestFailedMessageCode) -> HostMessage {
    failed_with(request, code, &[])
}

/// A `request.failed` with string parameters; a parameter that breaks the protocol's limits is
/// left out.
pub fn failed_with(
    request: &Identifier,
    code: RequestFailedMessageCode,
    parameters: &[(&str, Option<&str>)],
) -> HostMessage {
    let mut values = std::collections::HashMap::new();
    for (name, value) in parameters {
        let value = value.and_then(|value| ParametersValueString::try_from(value).ok());
        if let (Ok(name), Some(value)) = (ParametersKey::try_from(*name), value) {
            values.insert(name, ParametersValue::String(value));
        }
    }
    HostMessage::from(RequestFailedMessage {
        code,
        kind: RequestFailedMessageKind::RequestFailed,
        parameters: Parameters(values),
        request_id: request.clone(),
    })
}

/// The `notice` `core_outdated`: whether the resident core runs an executable other than the
/// `lervo` installed now, so the interface offers to restart the session host.
pub fn core_outdated(outdated: bool) -> Option<HostMessage> {
    let parameters = [(
        ParametersKey::try_from("outdated").ok()?,
        ParametersValue::Boolean(outdated),
    )];
    Some(HostMessage::from(NoticeMessage {
        code: Code::try_from("core_outdated").ok()?,
        kind: NoticeMessageKind::Notice,
        parameters: Parameters(parameters.into_iter().collect()),
    }))
}

/// The `notice` `core_unreachable`: whether the resident core was tried and could not be reached,
/// so work that waits does not start and the interface offers to try again, and the `reason` code
/// for why when the session host has one, such as `core_program_not_found` (pli_1ba304e2).
pub fn core_unreachable(unreachable: bool, reason: Option<&str>) -> Option<HostMessage> {
    let mut parameters = vec![(
        ParametersKey::try_from("unreachable").ok()?,
        ParametersValue::Boolean(unreachable),
    )];
    if let Some(reason) = reason.filter(|_| unreachable) {
        parameters.push((
            ParametersKey::try_from("reason").ok()?,
            ParametersValue::String(ParametersValueString::try_from(reason).ok()?),
        ));
    }
    Some(HostMessage::from(NoticeMessage {
        code: Code::try_from("core_unreachable").ok()?,
        kind: NoticeMessageKind::Notice,
        parameters: Parameters(parameters.into_iter().collect()),
    }))
}

/// The `notice` `lists_changed`: a list the interface shows may differ from the one it loaded,
/// so it loads that list again. It names the list and, for one project's agents, the project.
pub fn lists_changed(change: &ListChange) -> Option<HostMessage> {
    let (list, project) = match change {
        ListChange::Workspaces => ("workspaces", None),
        ListChange::Agents(project) => ("agents", project.as_deref()),
    };
    let text = |value: &str| ParametersValueString::try_from(value).map(ParametersValue::String);
    let mut parameters = vec![(ParametersKey::try_from("list").ok()?, text(list).ok()?)];
    if let Some(project) = project {
        parameters.push((
            ParametersKey::try_from("projectId").ok()?,
            text(project).ok()?,
        ));
    }
    Some(HostMessage::from(NoticeMessage {
        code: Code::try_from("lists_changed").ok()?,
        kind: NoticeMessageKind::Notice,
        parameters: Parameters(parameters.into_iter().collect()),
    }))
}

/// The `reason` parameter of a `request.failed`, such as why a session could not start.
pub fn failure_reason(message: &HostMessage) -> Option<String> {
    let HostMessage::RequestFailedMessage(failed) = message else {
        return None;
    };
    let parameters = serde_json::to_value(&failed.parameters).ok()?;
    parameters.get("reason")?.as_str().map(str::to_owned)
}

/// The answer to an `image.read`: the image's bytes, or `image_not_found`, with the reason when the
/// image was given and could not be kept. A code of its own would end the connection of a window from
/// before it: a takeover in place leaves such a window open.
pub fn image_data(
    request: &Identifier,
    session: &Identifier,
    image_id: &str,
    held: Held,
) -> HostMessage {
    match held {
        Held::Kept(media_type, data) => serde_json::from_value(serde_json::json!({
            "kind": "image.data",
            "requestId": request.as_str(),
            "sessionId": session.as_str(),
            "imageId": image_id,
            "mediaType": media_type,
            "data": data,
        }))
        .unwrap_or_else(|_| failed(request, RequestFailedMessageCode::ImageNotFound)),
        Held::Unkept(reason) => failed_with(
            request,
            RequestFailedMessageCode::ImageNotFound,
            &[("reason", Some(&reason))],
        ),
        Held::Unknown => failed(request, RequestFailedMessageCode::ImageNotFound),
    }
}

/// The answer to a `message.check`: what became of the message.
pub(crate) fn message_checked(
    request: &Identifier,
    message_id: &str,
    outcome: crate::turns::MessageOutcome,
) -> HostMessage {
    use crate::turns::MessageOutcome;
    let outcome = match outcome {
        MessageOutcome::Written => "written",
        MessageOutcome::Returned => "returned",
        // Still on its way is answered once it is not; nobody can tell what a cut one did.
        MessageOutcome::Pending | MessageOutcome::Unknown => "unknown",
        MessageOutcome::Absent => "absent",
    };
    serde_json::from_value(serde_json::json!({
        "kind": "message.checked",
        "requestId": request.as_str(),
        "messageId": message_id,
        "outcome": outcome,
    }))
    .unwrap_or_else(|_| failed(request, RequestFailedMessageCode::ApplicationFailed))
}

/// The answer to a `message.read`: the whole of the message.
pub fn message_text(request: &Identifier, message_id: &str, text: &str) -> HostMessage {
    serde_json::from_value(serde_json::json!({
        "kind": "message.text",
        "requestId": request.as_str(),
        "messageId": message_id,
        "text": text,
    }))
    .unwrap_or_else(|_| failed(request, RequestFailedMessageCode::ApplicationFailed))
}

/// The answer to a `session.send` whose text reached the provider.
pub fn sent(request: &Identifier, session: &Identifier) -> HostMessage {
    HostMessage::from(SessionSentMessage {
        kind: SessionSentMessageKind::SessionSent,
        request_id: request.clone(),
        session_id: session.clone(),
    })
}

/// The answer to a `session.interrupt` whose request reached the provider, or that found no
/// running turn.
pub fn interrupted(request: &Identifier, session: &Identifier) -> HostMessage {
    HostMessage::from(SessionInterruptedMessage {
        kind: SessionInterruptedMessageKind::SessionInterrupted,
        request_id: request.clone(),
        session_id: session.clone(),
    })
}

/// The `request.failed` for a failure the core reported, with its code and stage as parameters.
pub fn core_failed(request: &Identifier, failure: &Failure) -> HostMessage {
    let code = match failure.code {
        FailureCode::WorkspaceStartFailed => RequestFailedMessageCode::WorkspaceStartFailed,
        FailureCode::WorkspaceNotFound => RequestFailedMessageCode::WorkspaceNotFound,
        FailureCode::LaunchIntentInvalid => RequestFailedMessageCode::LaunchIntentInvalid,
        FailureCode::ProviderCliUnavailable => RequestFailedMessageCode::ProviderCliUnavailable,
        FailureCode::ProviderLoginUnavailable => RequestFailedMessageCode::ProviderLoginUnavailable,
        FailureCode::ConversationModeUnsupported => {
            RequestFailedMessageCode::ConversationModeUnsupported
        }
        FailureCode::ApplicationFailed => RequestFailedMessageCode::ApplicationFailed,
        FailureCode::ApplicationUnavailable => RequestFailedMessageCode::ApplicationUnavailable,
        FailureCode::ApplicationTimeout => RequestFailedMessageCode::ApplicationTimeout,
        FailureCode::InterruptUnsupported => RequestFailedMessageCode::InterruptUnsupported,
        FailureCode::QuestionNotOpen => RequestFailedMessageCode::QuestionNotOpen,
        FailureCode::ImagesUnsupported => RequestFailedMessageCode::ImagesUnsupported,
    };
    failed_with(
        request,
        code,
        &[
            ("coreCode", failure.core_code.as_deref()),
            ("stage", failure.stage.as_deref()),
            ("reason", failure.reason),
        ],
    )
}

pub fn application_result(request: &Identifier, result: Map<String, Value>) -> HostMessage {
    HostMessage::from(ApplicationResultMessage {
        kind: ApplicationResultMessageKind::ApplicationResult,
        request_id: request.clone(),
        result,
    })
}

/// A page of a running session. Its items hold every change up to `through_sequence`, which is
/// named only to a client that asked for it.
pub fn page(
    request: &Identifier,
    session: &Identifier,
    items: Vec<ConversationItem>,
    (has_earlier, has_later): (bool, bool),
    through_sequence: Option<u64>,
) -> HostMessage {
    HostMessage::from(ConversationPageMessage {
        has_earlier,
        has_later,
        items,
        kind: ConversationPageMessageKind::ConversationPage,
        request_id: request.clone(),
        session_id: session.clone(),
        stored: None,
        through_sequence,
    })
}

/// A page read from the index of a session that does not run, marked `stored` so the interface
/// opens the session before it expects the page to stream.
pub fn stored_page(
    request: &Identifier,
    session: &Identifier,
    items: Vec<ConversationItem>,
    has_earlier: bool,
    has_later: bool,
) -> HostMessage {
    HostMessage::from(ConversationPageMessage {
        has_earlier,
        has_later,
        items,
        kind: ConversationPageMessageKind::ConversationPage,
        request_id: request.clone(),
        session_id: session.clone(),
        stored: Some(true),
        through_sequence: None,
    })
}

pub fn appended(
    session: &Identifier,
    sequence: NonZeroU64,
    items: Vec<ConversationItem>,
) -> HostMessage {
    HostMessage::from(ConversationAppendedMessage {
        items,
        kind: ConversationAppendedMessageKind::ConversationAppended,
        sequence: Sequence(sequence),
        session_id: session.clone(),
    })
}

/// A delta, or `None` when the text or the identifier breaks the protocol's limits. The
/// transcript keeps deltas within them, so `None` means a defect upstream.
pub fn delta(
    session: &Identifier,
    sequence: NonZeroU64,
    item: &str,
    text: &str,
) -> Option<HostMessage> {
    Some(HostMessage::from(ConversationDeltaMessage {
        append: ConversationDeltaMessageAppend::try_from(text).ok()?,
        item_id: Identifier::try_from(item).ok()?,
        kind: ConversationDeltaMessageKind::ConversationDelta,
        sequence: Sequence(sequence),
        session_id: session.clone(),
    }))
}

pub fn resync_required(session: &Identifier) -> HostMessage {
    HostMessage::from(SessionResyncRequiredMessage {
        kind: SessionResyncRequiredMessageKind::SessionResyncRequired,
        session_id: session.clone(),
    })
}

#[cfg(test)]
#[path = "../tests/unit/messages.rs"]
mod tests;
