//! Carrying a decoder into the program that replaces the session host in place (ADE session-host
//! protocol, "Handing over"). The resident process ends with the program that started it, so the
//! next one opens the decoder anew, as after a restart. That loses nothing at a line boundary
//! outside a streaming message and a waiting question, so only then is there something to carry.

use lervo_session_core::ports::CarriedDecoder;

use super::LinkDecoder;
use crate::CoreLink;

impl LinkDecoder {
    pub(super) fn carry_at_boundary(&self) -> Option<CarriedDecoder> {
        let whole = !self.mid_line && !self.streaming && !self.asking;
        // A turn that ended is told to the session first, and what waits to be written is written.
        let settled = self.ended_on.is_none() && self.replies.is_empty() && self.late.is_empty();
        (whole && settled).then(|| CarriedDecoder {
            provider: self.provider.clone(),
            session_id: self.session_id.clone(),
            in_turn: self.in_turn,
            stop_input: self.stop_input.clone(),
        })
    }

    /// The decoder `carried` tells of, which opens on the running process at its next request.
    pub(crate) fn carried(core: CoreLink, decoder_id: String, carried: CarriedDecoder) -> Self {
        Self {
            in_turn: carried.in_turn,
            stop_input: carried.stop_input,
            opened_before: true,
            ..Self::new(core, decoder_id, carried.provider, carried.session_id)
        }
    }
}
