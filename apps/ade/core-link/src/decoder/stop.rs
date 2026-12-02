//! Stopping the provider's running turn (ADE core link, "Requests and responses").

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::{Core, Decoded, Failure, FailureCode};
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::json;

use super::LinkDecoder;
use crate::link::Route;
use crate::{DECODE_DEADLINE, DECODER_INTERRUPT, events, failures};

impl LinkDecoder {
    /// The bytes that stop the turn, asked of the process this decoder is open on. Without a turn
    /// there are none, but a core that starts turns still hears that the owner stopped the agent.
    pub(super) async fn stop_turn(&mut self) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        let supported = if self.open {
            self.core.advertised_by(self.generation, DECODER_INTERRUPT)
        } else {
            self.core.advertiser_of(DECODER_INTERRUPT).is_some()
        };
        if !supported {
            return Err(Failure::new(FailureCode::InterruptUnsupported));
        }
        if !self.open || !self.in_turn {
            if Core::takes_returns(&self.core) {
                let request = json!({"kind": "decoder.interrupt", "decoderId": self.decoder_id});
                let _ = self.decode(request, None).await;
            }
            return Ok((Vec::new(), Vec::new()));
        }
        let request = json!({"kind": "decoder.interrupt", "decoderId": self.decoder_id});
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
                Ok((bytes, decoded))
            }
            CoreLinkResponse::CoreFailedResponse(response) => {
                Err(failures::from_core(&response.code, None))
            }
            CoreLinkResponse::CoreResultResponse(_)
            | CoreLinkResponse::TranscriptPageResponse(_)
            | CoreLinkResponse::CoreChangedMessage(_)
            | CoreLinkResponse::CoreTurnsMessage(_) => {
                Err(Failure::new(FailureCode::ApplicationFailed))
            }
        }
    }
}
