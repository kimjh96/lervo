//! The session host's report that it ended a command because of the memory it took (ADE core link,
//! "Requests and responses").

use lervo_session_core::ports::{CommandOutgrew, CoreReport};
use serde_json::json;

use crate::CoreLink;
use crate::names::SESSION_COMMAND_OUTGREW;
use crate::session_report::Handed;

impl CoreLink {
    /// Sends the report to a process that advertised `session.command_outgrew`. The command has
    /// ended either way, so a report that no process takes, an older one's included, goes to the
    /// log: the agent may not hear why.
    pub(crate) async fn report_command_outgrew(&self, outgrew: &CommandOutgrew) {
        let request = |_| {
            json!({
                "kind": SESSION_COMMAND_OUTGREW,
                "sessionId": outgrew.session_id,
                "program": outgrew.program,
                "bytes": outgrew.bytes,
                "limitBytes": outgrew.limit_bytes,
                "ended": outgrew.ended,
            })
        };
        let cause = match self.hand_report(SESSION_COMMAND_OUTGREW, request).await {
            Handed::Taken => return,
            Handed::NotAdvertised => "core_takes_no_report",
            Handed::Lost(cause) => cause,
        };
        self.report(CoreReport::CommandOutgrewUnreported {
            session_id: outgrew.session_id.clone(),
            cause,
        });
    }
}
