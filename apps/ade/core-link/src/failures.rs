//! The core's failure codes in the session host's terms. The core-link protocol names them, so
//! this adapter, not the domain, reads them.

use lervo_session_core::ports::{Failure, FailureCode};

use crate::link::LinkError;

/// The failure for a code the core reported, keeping the core's code and stage for diagnosis.
pub(crate) fn from_core(core_code: &str, stage: Option<String>) -> Failure {
    let code = match core_code {
        "workspace_start_failed" => FailureCode::WorkspaceStartFailed,
        "workspace_not_found" => FailureCode::WorkspaceNotFound,
        "launch_intent_invalid" | "resume_unsupported" | "provider_unknown" => {
            FailureCode::LaunchIntentInvalid
        }
        "provider_cli_unavailable" => FailureCode::ProviderCliUnavailable,
        "provider_login_unavailable" => FailureCode::ProviderLoginUnavailable,
        "conversation_mode_unsupported" => FailureCode::ConversationModeUnsupported,
        "interrupt_unsupported" => FailureCode::InterruptUnsupported,
        "images_unsupported" => FailureCode::ImagesUnsupported,
        "question_not_open" | "questions_unsupported" => FailureCode::QuestionNotOpen,
        _ => FailureCode::ApplicationFailed,
    };
    Failure {
        code,
        core_code: Some(core_code.to_owned()),
        stage,
        reason: None,
    }
}

/// The failure for a request the link could not complete: an unreachable process and one that
/// did not answer in time stay distinct.
pub(crate) fn from_link(error: &LinkError) -> Failure {
    match error {
        LinkError::Unavailable => Failure::new(FailureCode::ApplicationUnavailable),
        LinkError::Timeout => Failure::new(FailureCode::ApplicationTimeout),
        LinkError::NotStarted(cause) => {
            Failure::new(FailureCode::ApplicationUnavailable).because(cause)
        }
        // The process that advertised the command is gone, so its successor may not know it.
        LinkError::Replaced => unsupported(),
    }
}

/// Why the session host refuses a command the running resident process has not advertised.
const COMMAND_UNSUPPORTED: &str = "command_unsupported";

/// Whether `failure` means that the resident process could not be reached at all, or could not
/// be started, rather than that it refused, timed out, or was replaced by one that may not know
/// the command.
pub(crate) fn unreachable(failure: &Failure) -> bool {
    failure.code == FailureCode::ApplicationUnavailable
        && failure.reason != Some(COMMAND_UNSUPPORTED)
}

/// Whether the resident process gave no answer, so the same request may succeed later: it could
/// not be reached, did not answer in time, or was replaced.
pub(crate) fn unanswered(failure: &Failure) -> bool {
    matches!(
        failure.code,
        FailureCode::ApplicationUnavailable | FailureCode::ApplicationTimeout
    ) && failure.core_code.is_none()
}

/// The failure for a command the running resident process has not advertised.
pub(crate) fn unsupported() -> Failure {
    Failure::new(FailureCode::ApplicationUnavailable).because(COMMAND_UNSUPPORTED)
}

/// The failure for a command result that does not match the command's schema.
pub(crate) fn result_invalid() -> Failure {
    Failure::new(FailureCode::ApplicationFailed).because("result_invalid")
}

#[cfg(test)]
mod tests {
    use lervo_session_core::ports::FailureCode;

    use super::{from_core, from_link, unanswered, unreachable, unsupported};
    use crate::link::LinkError;

    #[test]
    fn names_the_core_codes_and_keeps_them() {
        let failure = from_core("workspace_start_failed", Some("workstream".to_owned()));
        assert_eq!(failure.code, FailureCode::WorkspaceStartFailed);
        assert_eq!(failure.stage.as_deref(), Some("workstream"));
        assert_eq!(
            from_core("resume_unsupported", None).code,
            FailureCode::LaunchIntentInvalid
        );
        let unknown = from_core("disk_full", None);
        assert_eq!(unknown.code, FailureCode::ApplicationFailed);
        assert_eq!(unknown.core_code.as_deref(), Some("disk_full"));
        assert!(!unanswered(&unknown));
    }

    #[test]
    fn tells_no_answer_from_a_refusal() {
        for error in [
            LinkError::Unavailable,
            LinkError::Timeout,
            LinkError::Replaced,
            LinkError::NotStarted("core_start_failed"),
        ] {
            assert!(unanswered(&from_link(&error)), "{error:?}");
        }
        assert!(!unanswered(&from_core("message_too_long", None)));
    }

    #[test]
    fn keeps_a_timeout_apart_from_an_unreachable_process() {
        assert_eq!(
            from_link(&LinkError::Timeout).code,
            FailureCode::ApplicationTimeout
        );
        assert_eq!(
            from_link(&LinkError::Unavailable).code,
            FailureCode::ApplicationUnavailable
        );
    }

    #[test]
    fn keeps_why_a_core_could_not_be_started_and_counts_it_unreachable() {
        let failure = from_link(&LinkError::NotStarted("core_program_not_found"));
        assert_eq!(failure.code, FailureCode::ApplicationUnavailable);
        assert_eq!(failure.reason, Some("core_program_not_found"));
        assert!(unreachable(&failure) && unanswered(&failure));
        assert!(unreachable(&from_link(&LinkError::Unavailable)));
        assert!(!unreachable(&unsupported()));
    }
}
