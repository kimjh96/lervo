//! A native session's stream decoder in the resident process (ADE core link, "Failure meaning").

use std::collections::BTreeMap;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::{
    Decoded, DeliveredTurn, Failure, FailureCode, SentImage, StreamDecoder,
};
use lervo_session_core::status::SessionEvent;
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Value, json};

mod answer;
mod close;
mod open;

use crate::advertised::Ask;
use crate::link::{LinkError, Pin, Route};
use crate::{
    CoreLink, DECODE_DEADLINE, DECODER_DELIVERIES, DECODER_IMAGES, DECODER_INTERRUPT,
    DECODER_QUESTIONS, DECODER_SESSION, OUTPUT_CHUNK_BYTES, events, failures,
};

/// One native session's decoder in the resident process. It opens there on first use and again
/// after the resident process restarted; a restart loses only a partial line. Inside a turn or a
/// line it stays on the process it opened on, even after a CLI upgrade made another one current;
/// between them it opens again on the current one.
pub struct LinkDecoder {
    core: CoreLink,
    decoder_id: String,
    provider: String,
    /// The hosted session the decoder serves, named to a resident process that records usage.
    session_id: String,
    open: bool,
    /// The generation of the resident process the decoder is open on.
    generation: u64,
    /// Whether the open decoder heard the session's ID. One that opened unnamed is named as soon
    /// as that is safe: at once on a process that routes, and else before the next turn.
    named: bool,
    /// Whether the open decoder routes its conversation's mentions, as one opened with
    /// `deliveries` does.
    routed: bool,
    /// Between a turn's start and its finish, as the decoded status events say.
    in_turn: bool,
    /// The last output ended inside a line, which the resident process holds until the rest.
    mid_line: bool,
    /// The resident process this decoder keeps running inside a turn or a line, if any.
    held: Option<Pin>,
    /// What the core answered the provider with on its own, such as allowing a tool, waiting to
    /// be written.
    replies: Vec<u8>,
    /// The diagnostics log holds a `decoder.unrouted` for this decoder that no `decoder.rerouted`
    /// has followed.
    reported_unrouted: bool,
    /// Whether the decoder opened once, so a later open starts over on a process that knows
    /// nothing of it.
    opened_before: bool,
    /// The reset the next answer reports first, and whether output may have been lost.
    reset: Option<bool>,
}

/// What the resident process decoded, the input it answered with, and the pin that kept it
/// running from the request until the decoder decides whether to hold it.
type Answered = (Vec<Decoded>, Option<String>, Option<Pin>);

impl LinkDecoder {
    pub(crate) fn new(
        core: CoreLink,
        decoder_id: String,
        provider: String,
        session_id: String,
    ) -> Self {
        Self {
            core,
            decoder_id,
            provider,
            session_id,
            open: false,
            generation: 0,
            named: false,
            routed: false,
            in_turn: false,
            mid_line: false,
            held: None,
            replies: Vec::new(),
            reported_unrouted: false,
            opened_before: false,
            reset: None,
        }
    }

    /// Follows the turn and the line through `decoded`, and holds the resident process while
    /// either is open, because another process would start this decoder over. `pin` kept the
    /// process that answered running since the request, so a swap meanwhile cannot end it before
    /// the decoder holds it.
    fn track(&mut self, decoded: &[Decoded], mid_line: Option<bool>, pin: Option<Pin>) {
        for event in decoded {
            match event {
                Decoded::Status(SessionEvent::TurnStarted) => self.in_turn = true,
                Decoded::Status(SessionEvent::TurnFinished) => self.in_turn = false,
                _ => {}
            }
        }
        if let Some(mid_line) = mid_line {
            self.mid_line = mid_line;
        }
        if !self.holding() {
            self.held = None;
        } else if self.held.as_ref().map(|held| held.generation) != Some(self.generation) {
            self.held = pin
                .filter(|pin| pin.generation == self.generation)
                .or_else(|| self.core.link.pin(self.generation));
        }
    }

    /// Whether the decoder is inside a turn or a line, whose state only its process has.
    fn holding(&self) -> bool {
        self.in_turn || self.mid_line
    }

    /// Sends `request` for this decoder to the process it is open on, opening it first if needed
    /// and once more if that process no longer runs or knows it. Between turns and lines it opens
    /// on the current process when another one became current.
    ///
    /// `delivery` is the delivery a `decoder.send` performs. Only a decoder that is open routed
    /// names it, so a process that did not advertise `decoder.deliveries` never ends the link on
    /// a field it cannot validate, and one that did shows the turn as its sender's message.
    async fn decode(
        &mut self,
        request: Value,
        delivery: Option<&str>,
    ) -> Result<Answered, Failure> {
        for _ in 0..2 {
            if self.open
                && !self.holding()
                && self.generation != self.core.link.current_generation()
            {
                self.open = false;
            }
            self.ready().await?;
            let mut request = request.clone();
            if let Some(delivery) = delivery.filter(|_| self.routed) {
                request["deliveryId"] = Value::from(delivery);
            }
            let pin = self.core.link.pin(self.generation);
            let answer = self
                .core
                .ask_along(
                    request,
                    DECODE_DEADLINE,
                    Route::Holder(self.generation),
                    false,
                )
                .await;
            let response = match answer {
                Ok((response, _)) => response,
                // Its process ended, before the request or while it waited; the decoder's state
                // went with it, as after a restart. The request is sent once more, to the process
                // that starts, so what it carries is decoded instead of lost.
                Err(LinkError::Replaced | LinkError::Unavailable) => {
                    self.open = false;
                    continue;
                }
                Err(error) => return Err(failures::from_link(&error)),
            };
            match response {
                CoreLinkResponse::DecoderDecodedResponse(response) => {
                    let (answered, input) = answer::decoded(response);
                    let reset = self.reset.take().map(|lost| Decoded::Reset { lost });
                    return Ok((reset.into_iter().chain(answered).collect(), input, pin));
                }
                CoreLinkResponse::CoreFailedResponse(response)
                    if response.code.as_str() == "decoder_not_found" =>
                {
                    self.open = false;
                }
                CoreLinkResponse::CoreFailedResponse(response) => {
                    return Err(failures::from_core(&response.code, None));
                }
                CoreLinkResponse::CoreResultResponse(_)
                | CoreLinkResponse::TranscriptPageResponse(_)
                | CoreLinkResponse::CoreChangedMessage(_) => {
                    return Err(Failure::new(FailureCode::ApplicationFailed));
                }
            }
        }
        Err(Failure::new(FailureCode::ApplicationUnavailable))
    }
}

impl LinkDecoder {
    /// The bytes for the user's message or for the delivered turn of `delivery`, asked of the
    /// resident process, with what to show.
    async fn message(&mut self, request: Value, delivery: Option<&str>) -> (Vec<u8>, Vec<Decoded>) {
        match self.encode(request, delivery).await {
            Ok(encoded) => encoded,
            Err(failure) => (Vec::new(), vec![answer::unavailable(&failure)]),
        }
    }

    /// The bytes for `request` and what to show, or why there are none.
    async fn encode(
        &mut self,
        request: Value,
        delivery: Option<&str>,
    ) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        // Between turns the decoder holds no partial state, so one opened before its process
        // advertised `decoder.session` opens again, named, and this turn's usage is recorded.
        // Likewise a decoder opened before its process advertised `decoder.deliveries` opens
        // again, routed, so the conversation's mentions start reaching other agents. The process
        // running now is asked first when the record does not describe it, unless it already
        // failed an asking.
        if self.open && !(self.named && self.routed) && !self.holding() {
            let _ = self.core.learn_current(DECODE_DEADLINE, Ask::Once).await;
            let renamed = !self.named && self.core.advertiser_of(DECODER_SESSION).is_some();
            let rerouted = !self.routed && self.core.advertiser_of(DECODER_DELIVERIES).is_some();
            if renamed || rerouted {
                self.open = false;
            }
        }
        let answer = self
            .decode(request, delivery)
            .await
            .map(|(decoded, input, pin)| {
                self.track(&decoded, None, pin);
                (decoded, input)
            });
        match answer? {
            (decoded, Some(input)) => STANDARD
                .decode(input)
                .map(|bytes| (bytes, decoded))
                .map_err(|_| Failure::new(FailureCode::ApplicationFailed)),
            (decoded, None) => Ok((Vec::new(), decoded)),
        }
    }
}

impl StreamDecoder for LinkDecoder {
    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        let request = json!({"kind": "decoder.send", "decoderId": self.decoder_id, "text": text});
        self.message(request, None).await
    }

    /// Only a decoder that is open routed names the delivery to its process, which the decoder
    /// decides once it is open, so a decoder that opens for this turn already counts.
    async fn send_delivery(&mut self, text: &str, delivery_id: &str) -> DeliveredTurn {
        let request = json!({"kind": "decoder.send", "decoderId": self.decoder_id, "text": text});
        match self.encode(request, Some(delivery_id)).await {
            Ok((bytes, decoded)) if bytes.is_empty() => DeliveredTurn::Refused(decoded),
            Ok((bytes, decoded)) => DeliveredTurn::Encoded(bytes, decoded),
            Err(failure) if failures::unanswered(&failure) => {
                DeliveredTurn::Unanswered(vec![answer::unavailable(&failure)])
            }
            Err(failure) => DeliveredTurn::Refused(vec![answer::unavailable(&failure)]),
        }
    }

    /// Only a resident process that advertised `decoder.images` hears images.
    async fn send_with_images(
        &mut self,
        text: &str,
        images: &[SentImage],
    ) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        if self.core.advertiser_of(DECODER_IMAGES).is_none() {
            return Err(Failure::new(FailureCode::ImagesUnsupported));
        }
        let images: Vec<Value> = images
            .iter()
            .map(|image| json!({"mediaType": image.media_type, "data": image.data}))
            .collect();
        let request = json!({
            "kind": "decoder.send",
            "decoderId": self.decoder_id,
            "text": text,
            "images": images,
        });
        Ok(self.message(request, None).await)
    }

    /// Asks the resident process this decoder is open on for the bytes that stop the turn, when
    /// that process advertised `decoder.interrupt`. A decoder never opened has run no turn, so
    /// there is nothing to stop. During a turn this decoder holds its process, which knows it
    /// even when a newer one became current.
    async fn interrupt(&mut self) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        let supported = if self.open {
            self.core.advertised_by(self.generation, DECODER_INTERRUPT)
        } else {
            self.core.advertiser_of(DECODER_INTERRUPT).is_some()
        };
        if !supported {
            return Err(Failure::new(FailureCode::InterruptUnsupported));
        }
        if !self.open || !self.in_turn {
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
            | CoreLinkResponse::CoreChangedMessage(_) => {
                Err(Failure::new(FailureCode::ApplicationFailed))
            }
        }
    }

    /// Asks the resident process that decoded the question for the bytes that answer it, when
    /// that process advertised `decoder.questions`; a waiting question holds its process.
    async fn answer(
        &mut self,
        question: &str,
        answers: &BTreeMap<String, String>,
    ) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        if !self.open || !self.core.advertised_by(self.generation, DECODER_QUESTIONS) {
            return Err(Failure::new(FailureCode::QuestionNotOpen));
        }
        let request = json!({
            "kind": "decoder.answer",
            "decoderId": self.decoder_id,
            "requestId": question,
            "answers": answers,
        });
        let (decoded, input, pin) = self.decode(request, None).await?;
        self.track(&decoded, None, pin);
        let bytes = match input {
            Some(input) => STANDARD
                .decode(input)
                .map_err(|_| Failure::new(FailureCode::ApplicationFailed))?,
            None => Vec::new(),
        };
        Ok((bytes, decoded))
    }

    fn take_replies(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.replies)
    }

    async fn close(&mut self) -> Option<String> {
        self.close_decoder().await
    }

    async fn output(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        let mut all = Vec::new();
        for chunk in bytes.chunks(OUTPUT_CHUNK_BYTES) {
            let request = json!({
                "kind": "decoder.output",
                "decoderId": self.decoder_id,
                "data": STANDARD.encode(chunk),
            });
            match self.decode(request, None).await {
                Ok((decoded, replies, pin)) => {
                    self.track(&decoded, Some(!chunk.ends_with(b"\n")), pin);
                    // Replies that are not Base64 are lost; the provider then asks again or
                    // waits for the person's next message.
                    if let Some(bytes) = replies.and_then(|input| STANDARD.decode(input).ok()) {
                        self.replies.extend(bytes);
                    }
                    all.extend(decoded);
                }
                // The output went undecoded, so what the decoder last reported may no longer hold.
                Err(failure) => {
                    all.push(answer::unavailable(&failure));
                    all.push(Decoded::Reset { lost: true });
                    break;
                }
            }
        }
        all
    }
}
