//! What the core keeps of a session's words: the provider's own transcript, read page by page
//! (`transcript.read`), and a message of the owner's (`message.read`).

use lervo_session_core::ports::{Failure, FailureCode, TranscriptMark, TranscriptPage};
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Value, json};

use crate::names::{
    DECODER_HELD_ANSWERS, DECODER_PEER_ORIGIN, DECODER_PEER_SENDER, MESSAGE_READ, TRANSCRIPT_RESUME,
};
use crate::{COMMAND_DEADLINE, CoreLink, events, failures};

impl CoreLink {
    /// The whole of a message of the owner's the core keeps. Only a process that advertised
    /// `message.read` hears it.
    pub(crate) async fn read_owner_message(&self, message_id: &str) -> Result<String, Failure> {
        let Some(generation) = self
            .current_advertiser_of(MESSAGE_READ, COMMAND_DEADLINE)
            .await
        else {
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

    /// A page of a session's transcript. A core that advertised `transcript.resume` hears
    /// `resume: true`, so a read's last page carries its mark, and `after`, so the read starts
    /// right after that mark (ADR-0824). No other core can read from a mark, so a read with
    /// `after` gets the page of a lost mark without asking it, and the session host reads whole.
    pub(crate) async fn read_transcript(
        &self,
        workspace_id: &str,
        session_id: Option<&str>,
        after: Option<&str>,
        offset: u64,
        limit: u64,
    ) -> Result<TranscriptPage, Failure> {
        let mut request = json!({
            "kind": "transcript.read",
            "workspaceId": workspace_id,
            "offset": offset,
            "limit": limit,
        });
        if let Some(session_id) = session_id {
            request["sessionId"] = Value::from(session_id);
        }
        // Only the process running now, when it advertised `decoder.peer_origin`, hears
        // `peerOrigin`, so the page names where a crossed turn came from (ADR-0670). Any other
        // read goes to the current process as before, starting one when none runs.
        let generation = self
            .current_advertiser_of(DECODER_PEER_ORIGIN, COMMAND_DEADLINE)
            .await;
        if let Some(generation) = generation {
            request["peerOrigin"] = Value::from(true);
            // That process also names who sent a delivered turn when it advertised so (pli_79b5ffe8).
            if self.advertised_by(generation, DECODER_PEER_SENDER) {
                request["peerSender"] = Value::from(true);
            }
            // The same marks a live decoder gives, so a rebuilt index holds as many.
            if self.advertised_by(generation, DECODER_HELD_ANSWERS) {
                request["heldAnswers"] = Value::from(true);
            }
        }
        // A core that resumes reads is newer than one that names where a turn came from.
        let resumes =
            generation.is_some_and(|generation| self.advertised_by(generation, TRANSCRIPT_RESUME));
        match after {
            Some(_) if !resumes => {
                return Ok(TranscriptPage {
                    after_lost: true,
                    ..TranscriptPage::empty()
                });
            }
            Some(after) => {
                request["resume"] = Value::from(true);
                request["after"] = Value::from(after);
            }
            None if resumes => request["resume"] = Value::from(true),
            None => {}
        }
        let (answer, answered_by) = self
            .ask_on(request, COMMAND_DEADLINE, generation, false)
            .await?;
        match answer {
            CoreLinkResponse::TranscriptPageResponse(page) => Ok(TranscriptPage {
                items: page
                    .items
                    .into_iter()
                    .map(events::transcript_item)
                    .collect(),
                complete: page.complete,
                resume: page.resume.map(|resume| TranscriptMark {
                    after: resume.after.to_string(),
                    settled: resume.settled,
                }),
                after_lost: page.after_lost == Some(true),
                answered_by: Some(answered_by),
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
