//! Where a native session's turn runs, as the decoder follows it (ADE core link, "Turns the core
//! starts"): the process it holds for an open turn, and the word that the turn ended on one being
//! replaced.

use lervo_session_core::ports::Decoded;
use lervo_session_core::status::SessionEvent;

use super::LinkDecoder;
use crate::link::Pin;

impl LinkDecoder {
    /// Follows the turn and the line through `decoded`, and holds the resident process while the
    /// turn is open, because another process would start this decoder over. `pin` kept the
    /// process that answered running since the request, so a swap meanwhile cannot end it before
    /// the decoder holds it.
    pub(super) fn track(&mut self, decoded: &[Decoded], mid_line: Option<bool>, pin: Option<Pin>) {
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
    pub(super) fn holding(&self) -> bool {
        self.in_turn
    }

    /// A turn that ran across a CLI upgrade ended on the process this decoder held for it. The
    /// process that sends turns now was told in `turns.watch` that it runs, and hears of its end
    /// only from here (pli_18bc49f9).
    pub(super) fn tell_turn_ended(&mut self) {
        if let Some(generation) = self.ended_on.take() {
            self.core.tell_turn_ended(&self.session_id, generation);
        }
    }
}
