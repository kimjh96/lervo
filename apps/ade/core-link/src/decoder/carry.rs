//! Carrying a decoder into the program that replaces the session host in place (ADE session-host
//! protocol, "Handing over"). The resident process ends with the program that started it, so the
//! next one opens the decoder anew, as after a restart. That loses nothing at a line boundary
//! outside a streaming message and a waiting question, so only then is there something to carry.

use lervo_session_core::ports::CarriedDecoder;

use super::LinkDecoder;
use crate::CoreLink;

/// Why a decoder cannot be carried yet, as the session host's diagnostics name it.
mod not_yet {
    /// The provider wrote part of a line.
    pub(super) const LINE_OPEN: &str = "line_open";
    /// A message's text still streams.
    pub(super) const MESSAGE_STREAMING: &str = "message_streaming";
    /// A question waits for the owner's answer.
    pub(super) const QUESTION_WAITING: &str = "question_waiting";
    /// A turn ended, which the core was not told yet.
    pub(super) const TURN_END_UNTOLD: &str = "turn_end_untold";
    /// The provider was not given a reply yet.
    pub(super) const REPLY_UNWRITTEN: &str = "reply_unwritten";
    /// Output waits to be decoded or shown.
    pub(super) const OUTPUT_UNREAD: &str = "output_unread";
}

impl LinkDecoder {
    pub(super) fn carry_at_boundary(&self) -> Result<CarriedDecoder, &'static str> {
        let half_done = [
            (self.mid_line, not_yet::LINE_OPEN),
            (self.streaming, not_yet::MESSAGE_STREAMING),
            (self.asking, not_yet::QUESTION_WAITING),
            (self.ended.is_some(), not_yet::TURN_END_UNTOLD),
            (!self.replies.is_empty(), not_yet::REPLY_UNWRITTEN),
            (!self.late.is_empty(), not_yet::OUTPUT_UNREAD),
        ];
        if let Some((_, reason)) = half_done.into_iter().find(|(open, _)| *open) {
            return Err(reason);
        }
        Ok(CarriedDecoder {
            provider: self.provider.clone(),
            session_id: self.session_id.clone(),
            in_turn: self.in_turn,
            stop_input: self.stop_input.clone(),
            unsure: self.late.is_unsure(),
            outdated: self.outdated,
        })
    }

    /// The decoder `carried` tells of, which opens on the running process at its next request. A
    /// turn that may have ended counts as ended once its provider stays quiet from now on.
    pub(crate) fn carried(core: CoreLink, decoder_id: String, carried: CarriedDecoder) -> Self {
        let mut decoder = Self {
            in_turn: carried.in_turn,
            stop_input: carried.stop_input,
            outdated: carried.outdated,
            opened_before: true,
            ..Self::new(core, decoder_id, carried.provider, carried.session_id)
        };
        if carried.unsure {
            decoder.doubt_turn();
        }
        decoder
    }
}
