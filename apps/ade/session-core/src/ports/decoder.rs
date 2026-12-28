//! The decoder of one native session's provider stream.

use std::collections::BTreeMap;
use std::future::Future;

use serde::{Deserialize, Serialize};

use super::{Decoded, DeliveredTurn, Failure, FailureCode, SentImage};

/// A message of the owner's, as the core hears of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnerMessage {
    /// Its number, `msg_` and 24 hex digits.
    pub id: String,
    /// When the owner sent it, in milliseconds since the epoch.
    pub pressed_at_ms: u64,
}

/// What a decoder leaves for the one that goes on in the next program.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarriedDecoder {
    pub provider: String,
    pub session_id: String,
    /// Whether a turn runs.
    pub in_turn: bool,
    /// What stops the running turn, as the provider reads it.
    pub stop_input: Option<Vec<u8>>,
    /// Whether output of the running turn was lost, which may have held its end. A program from
    /// before 2026-12-25 leaves this out, and carried no such decoder.
    #[serde(default)]
    pub unsure: bool,
    /// Whether the provider runs on outdated settings (`StreamDecoder::settings_outdated`). A
    /// program from before ADR-1076 leaves this out, and the core says it again.
    #[serde(default)]
    pub outdated: bool,
}

/// Why a decoder that never moves to another program is not carried.
const NOT_CARRIED: &str = "decoder_not_carried";

/// Translates between the session host and one provider's structured stream. Provider formats
/// stay behind this port, so the session host never branches on a provider (invariant 2).
pub trait StreamDecoder: Send + 'static {
    /// What a decoder in the program that replaces this one needs to go on. While only this
    /// decoder can go on without losing output, a fixed code that says why.
    fn carry(&self) -> Result<CarriedDecoder, &'static str> {
        Err(NOT_CARRIED)
    }

    /// Encodes the user's text for the provider's standard input, with what to show for it.
    fn send(&mut self, text: &str) -> impl Future<Output = (Vec<u8>, Vec<Decoded>)> + Send;

    /// Encodes a delivered turn, so the core shows it as its sender's message rather than the
    /// user's. A decoder whose core does not route deliveries sends it as the user's text.
    fn send_delivery(
        &mut self,
        text: &str,
        _delivery_id: &str,
    ) -> impl Future<Output = DeliveredTurn> + Send {
        let encoded = self.send(text);
        async move {
            let (bytes, decoded) = encoded.await;
            DeliveredTurn::Encoded(bytes, decoded)
        }
    }

    /// Decodes a chunk of standard output. Chunks split anywhere, so the decoder keeps partial
    /// records until their end arrives.
    fn output(&mut self, bytes: &[u8]) -> impl Future<Output = Vec<Decoded>> + Send;

    /// Resolves once the answer to output that the decoder stopped waiting for has come; the
    /// session then reads what it decoded with `output` of no bytes. It may hold the turn's end,
    /// without which the session would wait for a turn that finished. Dropping the future loses
    /// nothing, so the session waits on it beside its other work. A decoder that waits for every
    /// answer never resolves it.
    fn late(&mut self) -> impl Future<Output = ()> + Send {
        std::future::pending()
    }

    /// Encodes the owner's message, which `_message` numbers for the core (core link, "Turns the
    /// core starts"), with what to show for it. It fails when the core gave nothing to write.
    /// A decoder that cannot carry images fails with `ImagesUnsupported`.
    fn send_message(
        &mut self,
        text: &str,
        images: &[SentImage],
        _message: &OwnerMessage,
    ) -> impl Future<Output = Result<(Vec<u8>, Vec<Decoded>), Failure>> + Send {
        let encoded = images.is_empty().then(|| self.send(text));
        async move {
            match encoded {
                Some(encoded) => Ok(encoded.await),
                None => Err(Failure::new(FailureCode::ImagesUnsupported)),
            }
        }
    }

    /// Encodes the request that stops the provider's running turn and keeps its session, with
    /// what to show for it. The bytes are empty when no turn is running. A decoder that cannot
    /// stop a turn fails with `InterruptUnsupported`.
    fn interrupt(
        &mut self,
    ) -> impl Future<Output = Result<(Vec<u8>, Vec<Decoded>), Failure>> + Send {
        std::future::ready(Err(Failure::new(FailureCode::InterruptUnsupported)))
    }

    /// Encodes the person's answers to the agent's question with choices (`question` is its
    /// `choices.requestId`), each by its question's text, with what to show for them. The answer is
    /// a message of the owner's, which `_message_id` numbers. A question
    /// that no longer waits, or a decoder that cannot answer, fails with `QuestionNotOpen`.
    fn answer(
        &mut self,
        _question: &str,
        _answers: &BTreeMap<String, String>,
        _message_id: &str,
    ) -> impl Future<Output = Result<(Vec<u8>, Vec<Decoded>), Failure>> + Send {
        std::future::ready(Err(Failure::new(FailureCode::QuestionNotOpen)))
    }

    /// Whether the core takes back a delivered turn that reached no provider. One that does not
    /// would lose it.
    fn takes_returns(&self) -> bool {
        false
    }

    /// The bytes that stop the provider's running turn, whichever it is, once the core gave them.
    /// With them a stop needs no answer of the core.
    fn stop_input(&self) -> Option<Vec<u8>> {
        None
    }

    /// Whether the core said that the provider started from settings no launch writes any more. A
    /// provider reads them only as it starts, so another start is what changes them (ADR-1076).
    fn settings_outdated(&self) -> bool {
        false
    }

    /// The session no longer counts its turn as running: the turn finished, or the provider ended.
    /// It comes after the session recorded that, so a core that asks what runs from then on is not
    /// told of the turn. A decoder whose core may have heard of the turn elsewhere tells it here.
    fn turn_ended(&mut self) {}

    /// The bytes the decoder answered the provider with on its own while decoding output, such
    /// as allowing a tool; the session writes them at once. Empty when there are none.
    fn take_replies(&mut self) -> Vec<u8> {
        Vec::new()
    }

    /// Ends the decoder once its session's process has ended, so the core forgets it and the
    /// turn it followed. Answers the ID the core knew the decoder by, which the session's exit
    /// report names, or `None` when the core never opened it.
    fn close(&mut self) -> impl Future<Output = Option<String>> + Send {
        async { None }
    }
}
