//! A native session's stream decoder in the resident process (ADE core link, "Failure meaning").

use std::collections::BTreeMap;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::{
    Core, Decoded, DeliveredTurn, Failure, FailureCode, OwnerMessage, SentImage, StreamDecoder,
};
use lervo_session_core::status::SessionEvent;
use lervo_session_protocol::core_link::CoreLinkResponse;
use serde_json::{Value, json};

mod answer;
mod close;
mod late;
mod open;
mod output;
mod stop;
mod stretch;

use late::{LATE_ANSWER, Late};
pub use stretch::OutputPatience;
use stretch::Stretch;

use crate::advertised::Ask;
use crate::link::{LinkError, Pin, Route};
use crate::names::{DECODER_MESSAGE_ID, DECODER_PRESSED_AT};
use crate::queued::queue;
use crate::{
    CoreLink, DECODE_DEADLINE, DECODER_DELIVERIES, DECODER_IMAGES, DECODER_QUESTIONS,
    DECODER_SESSION, failures,
};

/// One native session's decoder in the resident process. It opens there on first use and again
/// after the resident process restarted; a restart loses only a partial line. Inside a turn it
/// stays on the process it opened on, even after a CLI upgrade made another one current; between
/// turns it opens again on the current one. A partial line outside a turn holds no process: an
/// idle terminal ends its output at the prompt, without a newline, and so would keep a replaced
/// process running for as long as it stays idle (pli_dba1a245). Moving loses that line, which the
/// decoder reports, as after a restart.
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
    /// The process that decoded the end of the last turn, until the session says that the turn
    /// no longer runs.
    ended_on: Option<u64>,
    /// The last output ended inside a line, which the resident process holds until the rest.
    mid_line: bool,
    /// The resident process this decoder keeps running inside a turn, if any.
    held: Option<Pin>,
    /// What the core answered the provider with on its own, such as allowing a tool, waiting to
    /// be written.
    replies: Vec<u8>,
    /// The bytes that stop the provider's turn, once a process gave them.
    stop_input: Option<Vec<u8>>,
    /// The diagnostics log holds a `decoder.unrouted` for this decoder that no `decoder.rerouted`
    /// has followed.
    reported_unrouted: bool,
    /// Whether the decoder opened once, so a later open starts over on a process that knows
    /// nothing of it.
    opened_before: bool,
    /// The reset the next answer reports first, and whether output may have been lost.
    reset: Option<bool>,
    /// What the decoder told of the slow or failed reading it is in.
    stretch: Stretch,
    /// How long the next `decoder.output` answer is waited for, from the read's budget.
    output_wait: Duration,
    /// The `decoder.output` answers that wait to be read in order, which still count.
    late: Late,
}

/// What a request carries: the delivery it performs, or the owner's message by its number.
#[derive(Clone, Copy)]
enum Carries<'a> {
    Nothing,
    Delivery(&'a str),
    /// Its number, and when the owner sent it.
    Message(&'a str, Option<u64>),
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
            ended_on: None,
            mid_line: false,
            held: None,
            replies: Vec::new(),
            stop_input: None,
            reported_unrouted: false,
            opened_before: false,
            reset: None,
            stretch: Stretch::default(),
            output_wait: DECODE_DEADLINE,
            late: Late::default(),
        }
    }

    /// Follows the turn and the line through `decoded`, and holds the resident process while the
    /// turn is open, because another process would start this decoder over. `pin` kept the
    /// process that answered running since the request, so a swap meanwhile cannot end it before
    /// the decoder holds it.
    fn track(&mut self, decoded: &[Decoded], mid_line: Option<bool>, pin: Option<Pin>) {
        for event in decoded {
            match event {
                Decoded::Status(SessionEvent::TurnStarted) => {
                    self.in_turn = true;
                    self.ended_on = None;
                }
                Decoded::Status(SessionEvent::TurnFinished) => {
                    if self.in_turn {
                        self.ended_on = Some(self.generation);
                    }
                    self.in_turn = false;
                }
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
                .or_else(|| self.core.link.pin(self.generation))
                .map(Pin::for_turn);
        }
    }

    /// Whether the decoder is inside a turn, whose state only its process has. A partial line
    /// outside a turn does not count: it is lost on a move, and reported so.
    fn holding(&self) -> bool {
        self.in_turn
    }

    /// Sends `request` for this decoder to the process it is open on, opening it first if needed
    /// and once more if that process no longer runs or knows it. Between turns it opens on the
    /// current process when another one became current.
    ///
    /// Only a decoder that is open routed names the delivery a `decoder.send` performs, so a
    /// process that did not advertise `decoder.deliveries` never ends the link on a field it
    /// cannot validate, and one that did shows the turn as its sender's message. Likewise only a
    /// process that advertised `decoder.message_id` hears a message's number.
    async fn decode(&mut self, request: Value, carries: Carries<'_>) -> Result<Answered, Failure> {
        for _ in 0..2 {
            self.may_send(&request)?;
            self.ready().await?;
            let mut request = request.clone();
            match carries {
                Carries::Delivery(delivery) if self.routed => {
                    request["deliveryId"] = Value::from(delivery);
                }
                Carries::Message(message, pressed)
                    if self.core.advertised_by(self.generation, DECODER_MESSAGE_ID) =>
                {
                    request["messageId"] = Value::from(message);
                    let told = self.core.advertised_by(self.generation, DECODER_PRESSED_AT);
                    if let Some(pressed) = pressed.filter(|_| told) {
                        request["pressedAtMs"] = Value::from(pressed);
                    }
                }
                Carries::Nothing | Carries::Delivery(_) | Carries::Message(..) => {}
            }
            let pin = self.core.link.pin(self.generation);
            let (core, route) = (self.core.clone(), Route::Holder(self.generation));
            let sends = request["kind"] == "decoder.send" || request["kind"] == "decoder.answer";
            // The process holds output it was given, so its answer is waited for, not asked again,
            // and one later than the read waits is kept (`late`).
            let output = request["kind"] == "decoder.output";
            let deadline = if output { LATE_ANSWER } else { DECODE_DEADLINE };
            let asking = async move { core.ask_along(request, deadline, route, false).await };
            // A message for a provider is not queued between the lists of running turns and the
            // process (`Calls::sending`).
            let asked = if sends {
                let _sending = self.core.link.calls().sending.read().await;
                queue(asking).await
            } else {
                queue(asking).await
            };
            let answer = match asked.within(output.then_some(self.output_wait)).await {
                Ok(answer) => answer,
                Err(waiting) => return Err(self.keep_late(waiting, pin)),
            };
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
                | CoreLinkResponse::CoreChangedMessage(_)
                | CoreLinkResponse::CoreTurnsMessage(_)
                | CoreLinkResponse::CoreNoticesMessage(_) => {
                    return Err(Failure::new(FailureCode::ApplicationFailed));
                }
            }
        }
        Err(Failure::new(FailureCode::ApplicationUnavailable))
    }
}

impl LinkDecoder {
    /// The bytes for `request` and what to show, or why there are none.
    async fn encode(
        &mut self,
        request: Value,
        carries: Carries<'_>,
    ) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        // Between turns the decoder holds no partial state, so one opened before its process
        // advertised `decoder.session` opens again, named, and this turn's usage is recorded.
        // Likewise a decoder opened before its process advertised `decoder.deliveries` opens
        // again, routed, so the conversation's mentions start reaching other agents. The process
        // running now is asked first when the record does not describe it, unless it already
        // failed an asking.
        if request["kind"] == "decoder.send" {
            self.read_before_send().await;
        }
        if self.open && !(self.named && self.routed) && !self.holding() {
            let _ = self.core.learn_current(DECODE_DEADLINE, Ask::Once).await;
            let renamed = !self.named && self.core.advertiser_of(DECODER_SESSION).is_some();
            let rerouted = !self.routed && self.core.advertiser_of(DECODER_DELIVERIES).is_some();
            if renamed || rerouted {
                self.open = false;
            }
        }
        let answer = self
            .decode(request, carries)
            .await
            .map(|(decoded, input, pin)| {
                self.track(&decoded, None, pin);
                (self.take_read().into_iter().chain(decoded).collect(), input)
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
        match self.encode(request, Carries::Nothing).await {
            Ok(encoded) => encoded,
            Err(failure) => (Vec::new(), vec![answer::unavailable(&failure)]),
        }
    }

    /// Only a decoder that is open routed names the delivery to its process, which the decoder
    /// decides once it is open, so a decoder that opens for this turn already counts.
    async fn send_delivery(&mut self, text: &str, delivery_id: &str) -> DeliveredTurn {
        let request = json!({"kind": "decoder.send", "decoderId": self.decoder_id, "text": text});
        match self.encode(request, Carries::Delivery(delivery_id)).await {
            Ok((bytes, decoded)) if bytes.is_empty() => DeliveredTurn::Refused(decoded),
            Ok((bytes, decoded)) => DeliveredTurn::Encoded(bytes, decoded),
            Err(failure) if failures::unanswered(&failure) => {
                // Nothing else may ask an unreachable core while this session waits for it.
                if failures::unreachable(&failure) {
                    self.core.start_again();
                }
                DeliveredTurn::Unanswered(vec![answer::unavailable(&failure)])
            }
            Err(failure) => DeliveredTurn::Refused(vec![answer::unavailable(&failure)]),
        }
    }

    /// Only a resident process that advertised `decoder.images` hears images.
    async fn send_message(
        &mut self,
        text: &str,
        images: &[SentImage],
        message: &OwnerMessage,
    ) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        let mut request =
            json!({"kind": "decoder.send", "decoderId": self.decoder_id, "text": text});
        if !images.is_empty() {
            if self.core.advertiser_of(DECODER_IMAGES).is_none() {
                return Err(Failure::new(FailureCode::ImagesUnsupported));
            }
            request["images"] = images
                .iter()
                .map(|image| json!({"mediaType": image.media_type, "data": image.data}))
                .collect();
        }
        let carries = Carries::Message(&message.id, Some(message.pressed_at_ms));
        match self.encode(request, carries).await? {
            (bytes, _) if bytes.is_empty() => Err(Failure::new(FailureCode::ApplicationFailed)),
            encoded => Ok(encoded),
        }
    }

    /// Asks the resident process this decoder is open on for the bytes that stop the turn, when
    /// that process advertised `decoder.interrupt`. A decoder never opened has run no turn, so
    /// there is nothing to stop. During a turn this decoder holds its process, which knows it
    /// even when a newer one became current.
    async fn interrupt(&mut self) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        self.stop_turn().await
    }

    fn stop_input(&self) -> Option<Vec<u8>> {
        self.stop_input.clone()
    }

    fn takes_returns(&self) -> bool {
        Core::takes_returns(&self.core)
    }

    /// Asks the resident process that decoded the question for the bytes that answer it, when
    /// that process advertised `decoder.questions`; a waiting question holds its process.
    async fn answer(
        &mut self,
        question: &str,
        answers: &BTreeMap<String, String>,
        message_id: &str,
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
        let carries = Carries::Message(message_id, None);
        let (decoded, input, pin) = self.decode(request, carries).await?;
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

    /// A turn that ran across a CLI upgrade ended on the process this decoder held for it. The
    /// process that sends turns now was told in `turns.watch` that it runs, and hears of its end
    /// only from here (pli_18bc49f9).
    fn turn_ended(&mut self) {
        if let Some(generation) = self.ended_on.take() {
            self.core.tell_turn_ended(&self.session_id, generation);
        }
    }

    async fn close(&mut self) -> Option<String> {
        self.close_decoder().await
    }

    async fn output(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        self.read(bytes).await
    }

    async fn late(&mut self) {
        self.late_came().await;
    }
}
