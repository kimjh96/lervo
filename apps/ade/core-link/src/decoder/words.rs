//! The owner's words on their way to the provider: a message, and the answer to a question (ADE core
//! link, "Requests and responses"). The resident process gives the bytes that carry them.

use std::collections::BTreeMap;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::{Decoded, Failure, FailureCode, OwnerMessage, SentImage};
use serde_json::json;

use super::{Carries, LinkDecoder};
use crate::{DECODER_IMAGES, DECODER_QUESTIONS};

impl LinkDecoder {
    pub(super) async fn write_message(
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

    pub(super) async fn write_answer(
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
}
