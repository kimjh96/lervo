//! The room lines of deliveries that failed (Lervo ADE rooms, "The core link and the session host").

use std::collections::BTreeMap;

use lervo_session_core::ports::{Core, RoomDelivery};
use lervo_session_core::transcript::NoticeValue;

use super::starts::{StartFailure, Starts};
use crate::diagnostics::Field;
use crate::host::Host;
use crate::native::Outcome;
use crate::session::Command;

/// The room line's `stage` for an agent whose session failed at start.
const STAGE_START: &str = "start";

impl<C: Core> Host<C> {
    /// Records how a session's run started. A session that failed at start shows one line in the
    /// conversation whose mention set it off.
    pub(super) async fn first_turn(&self, starts: &mut Starts, session: &str, outcome: Outcome) {
        let reason = match outcome {
            Outcome::Succeeded => {
                starts.succeeded(session);
                return;
            }
            Outcome::Failed(reason) => reason,
        };
        self.diagnostics.record(
            "session.start_failed",
            &[
                ("session", Field::Code(session)),
                ("reason", Field::Code(&reason)),
            ],
        );
        if let Some(failure) = starts.failed(session) {
            self.report_start_failed(&failure, reason).await;
        }
    }

    /// Records a delivery that failed and shows it as a line in the session whose mention set it
    /// off.
    pub(super) async fn report_failed(&self, delivery: &RoomDelivery, code: String) {
        self.diagnostics
            .record("room.delivery_failed", &[("code", Field::Code(&code))]);
        let source = delivery
            .source_session_id
            .as_deref()
            .and_then(|id| self.running_session(id));
        if let Some(source) = source {
            let parameters = BTreeMap::from([("code".to_owned(), NoticeValue::Text(code))]);
            source
                .send(Command::Notice {
                    code: "room_delivery_failed".to_owned(),
                    parameters,
                    created_at_ms: None,
                })
                .await;
        }
    }

    /// Shows an agent's session that failed at start as one `room_delivery_failed` line in the
    /// session whose mention set off its first turn, with the agent, the provider's reason as
    /// `code`, and the failures in a row. An interface that knows no `stage` shows the code as any
    /// failed delivery's.
    pub(super) async fn report_start_failed(&self, failure: &StartFailure, reason: String) {
        let source = failure
            .source_session_id
            .as_deref()
            .and_then(|id| self.running_session(id));
        let Some(source) = source else {
            return;
        };
        let parameters = BTreeMap::from([
            ("code".to_owned(), NoticeValue::Text(reason)),
            (
                "stage".to_owned(),
                NoticeValue::Text(STAGE_START.to_owned()),
            ),
            (
                "agentId".to_owned(),
                NoticeValue::Text(failure.agent_id.clone()),
            ),
            (
                "attempts".to_owned(),
                NoticeValue::Integer(i64::from(failure.attempts)),
            ),
        ]);
        source
            .send(Command::Notice {
                code: "room_delivery_failed".to_owned(),
                parameters,
                created_at_ms: None,
            })
            .await;
    }
}
