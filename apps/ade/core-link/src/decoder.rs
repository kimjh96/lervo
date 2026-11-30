//! A native session's stream decoder in the resident process (ADE core link, "Failure meaning").

use std::collections::BTreeMap;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::{Decoded, Failure, FailureCode, SentImage, StreamDecoder};
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Input};
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Value, json};

mod open;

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
    /// Whether the open decoder heard the session's ID. One opened before its resident process
    /// advertised `decoder.session` opens again, named, before the next turn.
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
    async fn decode(&mut self, request: Value) -> Result<Answered, Failure> {
        for _ in 0..2 {
            if self.open
                && !self.holding()
                && self.generation != self.core.link.current_generation()
            {
                self.open = false;
            }
            if !self.open {
                let opened = self.open_decoder().await?;
                let (named, routed, generation) = (opened.named, opened.routed, opened.generation);
                match opened.response {
                    CoreLinkResponse::DecoderDecodedResponse(_) => {
                        self.open = true;
                        self.generation = generation;
                        self.named = named;
                        self.routed = routed;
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
            let pin = self.core.link.pin(self.generation);
            let answer = self
                .core
                .ask_along(
                    request.clone(),
                    DECODE_DEADLINE,
                    Route::Holder(self.generation),
                    false,
                )
                .await;
            let response = match answer {
                Ok((response, _)) => response,
                // Its process ended; the decoder's state went with it, as after a restart.
                Err(LinkError::Replaced) => {
                    self.open = false;
                    continue;
                }
                Err(error) => return Err(failures::from_link(&error)),
            };
            match response {
                CoreLinkResponse::DecoderDecodedResponse(response) => {
                    let mut decoded: Vec<Decoded> =
                        response.events.into_iter().map(events::decoded).collect();
                    decoded.extend(response.deliveries.into_iter().map(events::delivery));
                    let input = response.input.map(|input| input.to_string());
                    return Ok((decoded, input, pin));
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

/// The notice that replaces decoded events when the core cannot decode, so the user sees why.
fn unavailable(failure: &Failure) -> Decoded {
    let code = match failure.code {
        FailureCode::ApplicationUnavailable => "core_link_unavailable",
        _ => "core_decoding_failed",
    };
    Decoded::Conversation(Input::Item {
        content: Content::LervoNotice {
            code: code.to_owned(),
            parameters: Default::default(),
        },
        created_at_ms: now_ms(),
    })
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

impl LinkDecoder {
    /// The bytes for the user's message, asked of the resident process, with what to show.
    async fn message(&mut self, request: Value) -> (Vec<u8>, Vec<Decoded>) {
        // Between turns the decoder holds no partial state, so one opened before its process
        // advertised `decoder.session` opens again, named, and this turn's usage is recorded.
        // Likewise a decoder opened before its process advertised `decoder.deliveries` opens
        // again, routed, so the conversation's mentions start reaching other agents.
        let renamed = !self.named && self.core.advertiser_of(DECODER_SESSION).is_some();
        let rerouted = !self.routed && self.core.advertiser_of(DECODER_DELIVERIES).is_some();
        if self.open && (renamed || rerouted) && !self.in_turn && !self.mid_line {
            self.open = false;
        }
        let answer = self.decode(request).await.map(|(decoded, input, pin)| {
            self.track(&decoded, None, pin);
            (decoded, input)
        });
        match answer {
            Ok((decoded, Some(input))) => match STANDARD.decode(input) {
                Ok(bytes) => (bytes, decoded),
                Err(_) => (
                    Vec::new(),
                    vec![unavailable(&Failure::new(FailureCode::ApplicationFailed))],
                ),
            },
            Ok((decoded, None)) => (Vec::new(), decoded),
            Err(failure) => (Vec::new(), vec![unavailable(&failure)]),
        }
    }
}

impl StreamDecoder for LinkDecoder {
    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        let request = json!({"kind": "decoder.send", "decoderId": self.decoder_id, "text": text});
        self.message(request).await
    }

    /// Only a resident process that advertised `decoder.deliveries` hears the delivery, so an
    /// older one never ends the link on a field it cannot validate.
    async fn send_delivery(&mut self, text: &str, delivery_id: &str) -> (Vec<u8>, Vec<Decoded>) {
        let mut request =
            json!({"kind": "decoder.send", "decoderId": self.decoder_id, "text": text});
        if self.core.advertiser_of(DECODER_DELIVERIES).is_some() {
            request["deliveryId"] = Value::from(delivery_id);
        }
        self.message(request).await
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
        Ok(self.message(request).await)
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
        let (decoded, input, pin) = self.decode(request).await?;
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

    async fn output(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        let mut all = Vec::new();
        for chunk in bytes.chunks(OUTPUT_CHUNK_BYTES) {
            let request = json!({
                "kind": "decoder.output",
                "decoderId": self.decoder_id,
                "data": STANDARD.encode(chunk),
            });
            match self.decode(request).await {
                Ok((decoded, replies, pin)) => {
                    self.track(&decoded, Some(!chunk.ends_with(b"\n")), pin);
                    // Replies that are not Base64 are lost; the provider then asks again or
                    // waits for the person's next message.
                    if let Some(bytes) = replies.and_then(|input| STANDARD.decode(input).ok()) {
                        self.replies.extend(bytes);
                    }
                    all.extend(decoded);
                }
                Err(failure) => {
                    all.push(unavailable(&failure));
                    break;
                }
            }
        }
        all
    }
}
