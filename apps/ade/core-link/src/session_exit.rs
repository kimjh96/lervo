//! The session host's report that a hosted session's process ended (ADE core link, "Requests and
//! responses").

use serde_json::{Value, json};

use lervo_session_core::ports::CoreReport;
use lervo_session_core::signals::BackgroundCounts;

use crate::CoreLink;
use crate::names::{SESSION_BACKGROUND, SESSION_DECODER, SESSION_EXITED};
use crate::session_report::Handed;

impl CoreLink {
    /// Sends the report to a process that advertised `session.exited`. One that no process took
    /// is reported for the log. The report names the decoder of the run that ended only to a
    /// process that advertised `session.decoder`, and the background work's counts only to one
    /// that advertised `session.background`. The answer only says what was recorded.
    pub(crate) async fn report_session_exit(
        &self,
        session_id: &str,
        exit_code: Option<u8>,
        decoder_id: Option<&str>,
        background: Option<BackgroundCounts>,
    ) {
        let request = |generation| {
            let mut request =
                json!({"kind": SESSION_EXITED, "sessionId": session_id, "exitCode": exit_code});
            if let Some(decoder_id) = decoder_id
                && self.advertiser_of(SESSION_DECODER) == Some(generation)
            {
                request["decoderId"] = Value::from(decoder_id);
            }
            if let Some(counts) = background
                && self.advertiser_of(SESSION_BACKGROUND) == Some(generation)
            {
                request["backgroundTasks"] = json!({
                    "command": counts.command,
                    "subagent": counts.subagent,
                    "monitor": counts.monitor,
                    "other": counts.other,
                });
            }
            request
        };
        if let Handed::Lost(cause) = self.hand_report(SESSION_EXITED, request).await {
            self.report(CoreReport::SessionExitUnreported {
                session_id: session_id.to_owned(),
                cause,
            });
        }
    }
}
