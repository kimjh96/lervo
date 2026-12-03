//! What the core keeps of a session's words: the provider's own transcript, read page by page
//! (`transcript.read`), and a message of the owner's (`message.read`).

use lervo_session_core::ports::{Failure, FailureCode, TranscriptPage};
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Value, json};

use crate::names::MESSAGE_READ;
use crate::{COMMAND_DEADLINE, CoreLink, events, failures};

impl CoreLink {
    /// The whole of a message of the owner's the core keeps. Only a process that advertised
    /// `message.read` hears it.
    pub(crate) async fn read_owner_message(&self, message_id: &str) -> Result<String, Failure> {
        let Some(generation) = self.advertiser_of(MESSAGE_READ) else {
            return Err(failures::unsupported());
        };
        let request = json!({"kind": MESSAGE_READ, "messageId": message_id});
        let (answer, _) = self
            .ask_on(request, COMMAND_DEADLINE, Some(generation), false)
            .await?;
        match answer {
            CoreLinkResponse::CoreResultResponse(response) => response
                .result
                .get("text")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .ok_or_else(failures::result_invalid),
            CoreLinkResponse::CoreFailedResponse(response) => {
                Err(failures::from_core(&response.code, None))
            }
            _ => Err(Failure::new(FailureCode::ApplicationFailed)),
        }
    }

    pub(crate) async fn read_transcript(
        &self,
        workspace_id: &str,
        offset: u64,
        limit: u64,
    ) -> Result<TranscriptPage, Failure> {
        let request = json!({
            "kind": "transcript.read",
            "workspaceId": workspace_id,
            "offset": offset,
            "limit": limit,
        });
        match self.ask(request, COMMAND_DEADLINE).await? {
            CoreLinkResponse::TranscriptPageResponse(page) => Ok(TranscriptPage {
                items: page
                    .items
                    .into_iter()
                    .map(events::transcript_item)
                    .collect(),
                complete: page.complete,
            }),
            CoreLinkResponse::CoreFailedResponse(response) => {
                Err(failures::from_core(&response.code, None))
            }
            CoreLinkResponse::CoreResultResponse(_)
            | CoreLinkResponse::DecoderDecodedResponse(_)
            | CoreLinkResponse::CoreChangedMessage(_)
            | CoreLinkResponse::CoreTurnsMessage(_)
            | CoreLinkResponse::CoreNoticesMessage(_) => {
                Err(Failure::new(FailureCode::ApplicationFailed))
            }
        }
    }
}
