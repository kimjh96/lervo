//! The session host's report that a hosted session's process ended (ADE core link, "Requests and
//! responses").

use serde_json::{Value, json};

use crate::link::{LinkError, Route};
use crate::{COMMAND_DEADLINE, CoreLink};

/// The exit report, a core-link request that a resident process advertises in `workspace.list`
/// beside its application commands.
pub(crate) const SESSION_EXITED: &str = "session.exited";
/// `session.exited`'s `decoderId`, which a resident process advertises beside `session.exited`.
/// It names the decoder of the run that ended; no other process hears the field.
const SESSION_DECODER: &str = "session.decoder";

impl CoreLink {
    /// Sends the report only to the resident process that advertised `session.exited`; an older
    /// one ends the link on a request it cannot validate. When a swap replaced that process
    /// before the new one's commands were recorded, it asks the current one once and sends the
    /// report there. The report names the decoder of the run that ended only to a process that
    /// advertised `session.decoder`. The answer only says what was recorded.
    pub(crate) async fn report_session_exit(
        &self,
        session_id: &str,
        exit_code: Option<u8>,
        decoder_id: Option<&str>,
    ) {
        for _ in 0..2 {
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
            let route = Route::Only(generation);
            match self
                .ask_along(request, COMMAND_DEADLINE, route, false)
                .await
            {
                Err(LinkError::Replaced) => {
                    let _ = self.refresh_advertised(None, COMMAND_DEADLINE).await;
                }
                _ => return,
            }
        }
    }
}
