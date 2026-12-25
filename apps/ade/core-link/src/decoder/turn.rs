//! Where a native session's turn runs, as the decoder follows it (ADE core link, "Turns the core
//! starts"): the process it holds while only that process can decode what comes next, and the
//! word that a turn ended which the process that sends turns did not decode.

use lervo_session_core::ports::Decoded;
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::Input;

use super::LinkDecoder;
use crate::link::Pin;

/// Where a turn's end was read.
#[derive(Clone, Copy)]
pub(crate) enum TurnEnd {
    /// The process of this generation decoded it.
    DecodedOn(u64),
    /// No process did: the output that may have held it was lost, and the provider stayed quiet.
    Unread,
}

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
                    self.ended = None;
                    self.asking = false;
                    self.question_over();
                }
                Decoded::Status(SessionEvent::TurnFinished) => {
                    if self.in_turn {
                        self.ended = Some(TurnEnd::DecodedOn(self.generation));
                    }
                    (self.in_turn, self.streaming, self.asking) = (false, false, false);
                    self.question_over();
                }
                Decoded::Status(SessionEvent::QuestionAsked) => {
                    self.asking = true;
                    self.question_waits();
                }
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

    /// Ends the running turn whose end no process read, if one runs, and says so. The process the
    /// decoder is open on still takes the turn for running and would say nothing as the next one
    /// starts, so the next request opens the decoder anew, outside a turn.
    pub(super) fn end_unread(&mut self) -> Option<Decoded> {
        if !self.in_turn {
            return None;
        }
        let finished = Decoded::Status(SessionEvent::TurnFinished);
        self.track(std::slice::from_ref(&finished), Some(false), None);
        self.ended = Some(TurnEnd::Unread);
        self.open = false;
        Some(finished)
    }

    /// Passes on where the last turn's end was read, once. The process that sends turns now was
    /// told in `turns.watch` that the turn runs. When the end came on a process being replaced,
    /// which this decoder held for a line, a streaming message, or a question (pli_18bc49f9), or
    /// was lost with the turn's output (pli_c1577541), it hears of it only from here.
    pub(super) fn tell_turn_ended(&mut self) {
        if let Some(end) = self.ended.take() {
            self.telling = Some(self.core.tell_turn_ended(&self.session_id, end));
        }
    }

    /// Resolves once the word of the last turn's end is queued for the process that sends turns,
    /// or is known to go to nobody. What starts the next turn waits for it: a process that heard
    /// of the next turn first would take the end for that one's (pli_aac69cff).
    pub(super) async fn turn_end_told(&mut self) {
        if let Some(telling) = &mut self.telling {
            // It ends by being dropped, so there is nothing to read from it.
            let _ = telling.await;
            self.telling = None;
        }
    }
}
