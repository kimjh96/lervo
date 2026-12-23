//! The session host's report that a hosted session's process ended (ADE core link, "Requests and
//! responses").

use serde_json::{Value, json};

use lervo_session_core::ports::CoreReport;
use lervo_session_core::signals::BackgroundCounts;
use lervo_session_protocol::core_link::CoreLinkResponse;

use crate::advertised::Ask;
use crate::link::{LinkError, Route};
use crate::names::{SESSION_BACKGROUND, SESSION_DECODER, SESSION_EXITED};
use crate::{COMMAND_DEADLINE, CoreLink};

impl CoreLink {
    /// Sends the report only to a resident process that advertised `session.exited`; an older
    /// one ends the link on a request it cannot validate. The process running now is asked what
    /// it advertises first, unless that is known: a session taken over in place can end before
    /// the new program has reached a core. When a swap replaces that process meanwhile, the
    /// next one gets the report. One that no process took is reported for the log. The report
    /// names the decoder of the run that ended only to a process that advertised
    /// `session.decoder`, and the background work's counts only to one that advertised
    /// `session.background`. The answer only says what was recorded.
    pub(crate) async fn report_session_exit(
        &self,
        session_id: &str,
        exit_code: Option<u8>,
        decoder_id: Option<&str>,
        background: Option<BackgroundCounts>,
    ) {
        let mut cause = "core_replaced";
        for _ in 0..2 {
            if self
                .learn_current(COMMAND_DEADLINE, Ask::Again)
                .await
                .is_err()
            {
                cause = "advertisement_unknown";
                break;
            }
            let Some(generation) = self.advertiser_of(SESSION_EXITED) else {
                return;
            };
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
            let route = Route::Only(generation);
            match self
                .ask_along(request, COMMAND_DEADLINE, route, false)
                .await
            {
                Err(LinkError::Replaced) => {}
                Err(error) => {
                    cause = match error {
                        LinkError::Timeout => "core_timeout",
                        LinkError::NotStarted(why) => why,
                        LinkError::Unavailable | LinkError::Replaced => "core_unavailable",
                    };
                    break;
                }
                Ok((CoreLinkResponse::CoreFailedResponse(_), _)) => {
                    cause = "core_failed";
                    break;
                }
                Ok(_) => return,
            }
        }
        self.report(CoreReport::SessionExitUnreported {
            session_id: session_id.to_owned(),
            cause,
        });
    }
}
