//! Stopping the provider's running turn (ADE core link, "Requests and responses").

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::{Decoded, Failure, FailureCode};
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::json;

use super::LinkDecoder;
use crate::link::Route;
use crate::{DECODE_DEADLINE, DECODER_INTERRUPT, events, failures};

impl LinkDecoder {
    /// The bytes that stop the turn, asked of the process this decoder is open on. A decoder that
    /// does not hold a replaced process opens on the current one first, as any request does, and
    /// tells it that the turn runs (`inTurn`), so a replaced process is never asked.
    pub(super) async fn stop_turn(&mut self) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        let request = json!({"kind": "decoder.interrupt", "decoderId": self.decoder_id});
        let running = self.open && self.in_turn;
        if running {
            // Decided before support is asked: the process that would stop the turn is the one
            // it goes to, not a replaced one that may have ended.
            self.may_send(&request)?;
        }
        let supported = if self.open {
            self.core.advertised_by(self.generation, DECODER_INTERRUPT)
        } else {
            self.core.advertiser_of(DECODER_INTERRUPT).is_some()
        };
        if !supported {
            return Err(Failure::new(FailureCode::InterruptUnsupported));
        }
        if !running {
            return Ok((Vec::new(), Vec::new()));
        }
        self.ready().await?;
        let pin = self.core.link.pin(self.generation);
        let (response, _) = self
            .core
            .ask_along(
                request,
                DECODE_DEADLINE,
                Route::Holder(self.generation),
                false,
            )
            .await
            .map_err(|error| failures::from_link(&error))?;
        match response {
            CoreLinkResponse::DecoderDecodedResponse(response) => {
                let decoded: Vec<Decoded> =
                    response.events.into_iter().map(events::decoded).collect();
                self.track(&decoded, None, pin);
                let bytes = match response.input {
                    Some(input) => STANDARD
                        .decode(input.to_string())
                        .map_err(|_| Failure::new(FailureCode::ApplicationFailed))?,
                    None => Vec::new(),
                };
                if !bytes.is_empty() {
                    self.question_over();
                }
                Ok((bytes, decoded))
            }
            CoreLinkResponse::CoreFailedResponse(response) => {
                Err(failures::from_core(&response.code, None))
            }
            CoreLinkResponse::CoreResultResponse(_)
            | CoreLinkResponse::TranscriptPageResponse(_)
            | CoreLinkResponse::CoreChangedMessage(_)
            | CoreLinkResponse::CoreTurnsMessage(_)
            | CoreLinkResponse::CoreNoticesMessage(_) => {
                Err(Failure::new(FailureCode::ApplicationFailed))
            }
        }
    }
}
