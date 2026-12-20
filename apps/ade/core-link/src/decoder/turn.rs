//! Where a native session's turn runs, as the decoder follows it (ADE core link, "Turns the core
//! starts"): the process it holds while only that process can decode what comes next, and the
//! word that a turn ended on one being replaced.

use lervo_session_core::ports::Decoded;
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::Input;

use super::LinkDecoder;
use crate::link::Pin;

impl LinkDecoder {
    /// Follows the turn, the line, the streaming message, and a waiting question through
    /// `decoded`, and holds the resident process while only it can decode what comes next. `pin`
    /// kept the process that answered running since the request, so a swap meanwhile cannot end
    /// it before the decoder holds it.
    pub(super) fn track(&mut self, decoded: &[Decoded], mid_line: Option<bool>, pin: Option<Pin>) {
        for event in decoded {
            match event {
                Decoded::Status(SessionEvent::TurnStarted) => {
                    self.in_turn = true;
                    self.ended_on = None;
                    self.asking = false;
                }
                Decoded::Status(SessionEvent::TurnFinished) => {
                    if self.in_turn {
                        self.ended_on = Some(self.generation);
                    }
                    (self.in_turn, self.streaming, self.asking) = (false, false, false);
                }
                Decoded::Status(SessionEvent::QuestionAsked) => self.asking = true,
                Decoded::Conversation(Input::Start { .. }) => self.streaming = true,
                // A new item completes the streaming one first.
                Decoded::Conversation(Input::Finish | Input::Item { .. }) => {
                    self.streaming = false;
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

    /// Whether only the decoder's process can decode what comes next: inside a turn, the rest of
    /// a line, of a message whose text streams, or of a question that waits for the owner's
    /// answer. Anywhere else in a turn the decoder moves to the current process, which hears that
    /// a turn runs (`inTurn`), so a replaced process decodes no turn's end and writes nothing
    /// more (2026-12-20, pli_394cf43f). A partial line outside a turn does not hold: it is lost
    /// on a move, and reported so.
    pub(super) fn holding(&self) -> bool {
        self.in_turn && (self.mid_line || self.streaming || self.asking)
    }

    /// A turn ended on a process being replaced: one that this decoder held for a line, a
    /// streaming message, or a question when the turn's end came. The process that sends turns
    /// now was told in `turns.watch` that it runs, and hears of its end only from here
    /// (pli_18bc49f9).
    pub(super) fn tell_turn_ended(&mut self) {
        if let Some(generation) = self.ended_on.take() {
            self.core.tell_turn_ended(&self.session_id, generation);
        }
    }
}
