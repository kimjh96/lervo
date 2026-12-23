//! Whether a native session's provider ever worked in a run (Lervo ADE rooms, "A session that
//! fails at start"). A run whose turns all end with the core's `provider_turn_failed` notice
//! before the provider wrote anything failed at start: Claude Code that cannot resume a session
//! answers its first turn with `error_during_execution` and exits, and a session that cannot
//! reach its provider fails every turn. A turn that wrote a message, asked a question, or used a
//! tool before it failed is an ordinary failure, however long it ran. Only the core's decoded
//! items are read, so no provider format leaks in (invariant 2).

use lervo_session_core::ports::Decoded;
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input, NoticeValue};
use serde::{Deserialize, Serialize};

/// The notice the core's decoder adds to a turn that did not succeed.
const PROVIDER_TURN_FAILED: &str = "provider_turn_failed";
/// The notice parameter that names how the turn failed, such as `error_during_execution`.
const SUBTYPE: &str = "subtype";
/// The reason a failed turn names when its notice carries no subtype.
const UNKNOWN: &str = "unknown";

/// What the run's first finished turn showed.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// The turn ended with `provider_turn_failed` and no turn of the run succeeded before it,
    /// with the notice's subtype.
    Failed(String),
    /// The provider wrote something in the run, or a turn of it ended without failing.
    Succeeded,
}

/// Follows a run's decoded events until the first finished turn decides the run.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FirstTurn {
    /// The subtype of a `provider_turn_failed` notice the turn now ending carries.
    failing: Option<String>,
    /// Set once a turn succeeded or the provider wrote anything; a later failed turn is an
    /// ordinary failure.
    succeeded: bool,
    /// The subtype of the run's latest start failure.
    failed: Option<String>,
}

impl FirstTurn {
    /// Reads one decoded event, and answers the outcome of a turn that it finished while the run
    /// had no successful turn yet. A run that keeps failing answers `Failed` for each such turn.
    pub(crate) fn observe(&mut self, decoded: &Decoded) -> Option<Outcome> {
        if self.succeeded {
            return None;
        }
        if worked(decoded) {
            // The provider started: what fails from here is an ordinary failure.
            self.succeeded = true;
            self.failing = None;
            self.failed = None;
            return Some(Outcome::Succeeded);
        }
        match decoded {
            Decoded::Conversation(Input::Item {
                content: Content::LervoNotice { code, parameters },
                ..
            }) if code == PROVIDER_TURN_FAILED => {
                let subtype = match parameters.get(SUBTYPE) {
                    Some(NoticeValue::Text(subtype)) if !subtype.is_empty() => subtype.clone(),
                    _ => UNKNOWN.to_owned(),
                };
                self.failing = Some(subtype);
                None
            }
            Decoded::Status(SessionEvent::TurnFinished) => match self.failing.take() {
                Some(subtype) => {
                    self.failed = Some(subtype.clone());
                    Some(Outcome::Failed(subtype))
                }
                None => {
                    self.succeeded = true;
                    self.failed = None;
                    Some(Outcome::Succeeded)
                }
            },
            _ => None,
        }
    }

    /// How the run ended: a start failure whose turn never finished, such as when the provider
    /// exited right after the notice, still to report; and whether the run failed at start, so
    /// that no turn of it succeeded and at least one failed.
    pub(crate) fn end(&mut self) -> (Option<Outcome>, bool) {
        if self.succeeded {
            return (None, false);
        }
        let unreported = self.failing.take().map(Outcome::Failed);
        let failed = unreported.is_some() || self.failed.is_some();
        (unreported, failed)
    }
}

/// Whether the decoded event shows the provider working: an agent message, a question, or a tool
/// call, complete or streaming.
fn worked(decoded: &Decoded) -> bool {
    let (Decoded::Conversation(Input::Item { content, .. })
    | Decoded::Conversation(Input::Start { content, .. })) = decoded
    else {
        return false;
    };
    matches!(
        content,
        Content::AgentMessage(_) | Content::Question { .. } | Content::ToolActivity { .. }
    )
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use lervo_session_core::ports::Decoded;
    use lervo_session_core::status::SessionEvent;
    use lervo_session_core::transcript::{Content, Input, NoticeValue, ToolStatus};

    use super::{FirstTurn, Outcome};

    fn notice(code: &str, subtype: Option<&str>) -> Decoded {
        let parameters = subtype
            .map(|subtype| ("subtype".to_owned(), NoticeValue::Text(subtype.to_owned())))
            .into_iter()
            .collect::<BTreeMap<_, _>>();
        Decoded::Conversation(Input::Item {
            content: Content::LervoNotice {
                code: code.to_owned(),
                parameters,
            },
            created_at_ms: 1,
        })
    }

    const FINISHED: Decoded = Decoded::Status(SessionEvent::TurnFinished);

    #[test]
    fn names_a_first_turn_that_failed_and_each_failed_turn_after_it() {
        let mut first = FirstTurn::default();
        assert_eq!(
            first.observe(&notice(
                "provider_turn_failed",
                Some("error_during_execution")
            )),
            None
        );
        assert_eq!(
            first.observe(&FINISHED),
            Some(Outcome::Failed("error_during_execution".to_owned()))
        );
        first.observe(&notice("provider_turn_failed", None));
        assert_eq!(
            first.observe(&FINISHED),
            Some(Outcome::Failed("unknown".to_owned()))
        );
        assert_eq!(first.end(), (None, true));
    }

    #[test]
    fn stops_following_once_a_turn_succeeded() {
        let mut first = FirstTurn::default();
        first.observe(&notice("turn_stopped", None));
        assert_eq!(first.observe(&FINISHED), Some(Outcome::Succeeded));
        first.observe(&notice("provider_turn_failed", Some("error_max_turns")));
        assert_eq!(first.observe(&FINISHED), None);
        assert_eq!(first.end(), (None, false));
    }

    #[test]
    fn takes_a_turn_that_worked_before_it_failed_as_an_ordinary_failure() {
        // A resumed run whose turn used tools for a long time and then hit an API error.
        let mut first = FirstTurn::default();
        let tool = Decoded::Conversation(Input::Item {
            content: Content::ToolActivity {
                name: "Bash".to_owned(),
                status: ToolStatus::Succeeded,
                calls: 1,
                detail: None,
            },
            created_at_ms: 1,
        });
        assert_eq!(first.observe(&tool), Some(Outcome::Succeeded));
        first.observe(&notice(
            "provider_turn_failed",
            Some("error_during_execution"),
        ));
        assert_eq!(first.observe(&FINISHED), None);
        assert_eq!(first.end(), (None, false));

        let mut streamed = FirstTurn::default();
        let message = Decoded::Conversation(Input::Start {
            content: Content::AgentMessage(String::new()),
            created_at_ms: 1,
        });
        assert_eq!(streamed.observe(&message), Some(Outcome::Succeeded));
        streamed.observe(&notice(
            "provider_turn_failed",
            Some("error_during_execution"),
        ));
        assert_eq!(streamed.end(), (None, false));
    }

    #[test]
    fn counts_a_failed_notice_whose_turn_never_finished() {
        let mut first = FirstTurn::default();
        first.observe(&notice(
            "provider_turn_failed",
            Some("error_during_execution"),
        ));
        assert_eq!(
            first.end(),
            (
                Some(Outcome::Failed("error_during_execution".to_owned())),
                true
            )
        );
        assert_eq!(FirstTurn::default().end(), (None, false));
    }
}
