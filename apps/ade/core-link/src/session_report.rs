//! Handing the core a report about a session that it needs once and nobody waits for (ADE core
//! link, "Requests and responses").

use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::Value;

use crate::advertised::Ask;
use crate::link::{LinkError, Route};
use crate::{COMMAND_DEADLINE, CoreLink};

/// What became of a report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Handed {
    Taken,
    /// The process running now does not take such a report.
    NotAdvertised,
    /// No process took it, with why as a code.
    Lost(&'static str),
}

impl CoreLink {
    /// Sends the report `kind` only to a resident process that advertised it; an older one ends
    /// the link on a request it cannot validate. The process running now is asked what it
    /// advertises first, unless that is known: a session taken over in place can have something
    /// to report before the new program has reached a core. When a swap replaces that process
    /// meanwhile, the next one gets the report, which `request` builds for a generation.
    pub(crate) async fn hand_report(
        &self,
        kind: &str,
        request: impl Fn(u64) -> Value + Send + Sync,
    ) -> Handed {
        for _ in 0..2 {
            let learned = self.learn_current(COMMAND_DEADLINE, Ask::Again).await;
            if learned.is_err() {
                return Handed::Lost("advertisement_unknown");
            }
            let Some(generation) = self.advertiser_of(kind) else {
                return Handed::NotAdvertised;
            };
            let (request, route) = (request(generation), Route::Only(generation));
            let answer = self
                .ask_along(request, COMMAND_DEADLINE, route, false)
                .await;
            match answer {
                Err(LinkError::Replaced) => {}
                Err(LinkError::Timeout) => return Handed::Lost("core_timeout"),
                Err(LinkError::NotStarted(why)) => return Handed::Lost(why),
                Err(LinkError::Unavailable) => return Handed::Lost("core_unavailable"),
                Ok((CoreLinkResponse::CoreFailedResponse(_), _)) => {
                    return Handed::Lost("core_failed");
                }
                Ok(_) => return Handed::Taken,
            }
        }
        Handed::Lost("core_replaced")
    }
}
