//! The provider's own transcript of a session, read page by page (`transcript.read`).

use lervo_session_core::ports::{Failure, FailureCode, TranscriptPage};
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::json;

use crate::{COMMAND_DEADLINE, CoreLink, events, failures};

impl CoreLink {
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
