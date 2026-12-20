//! Closing a stream decoder once its session's process has ended (ADE core link, "Requests and
//! responses").

use serde_json::json;

use super::LinkDecoder;
use crate::CLOSE_DEADLINE;
use crate::link::Route;
use crate::names::ROOM_INTERRUPTED;

impl LinkDecoder {
    /// Sends `decoder.close` to the process the decoder is open on, which forgets the decoder,
    /// and lets go of that process. The resident process keeps at most 256 decoders, so a decoder
    /// left open after its session ended counts against every later session until the process
    /// releases it by its own rules. A decoder that never opened, or whose process ended, has
    /// nothing to close. The answer is the decoder's ID whenever a resident process opened it.
    ///
    /// Only a process that advertised `room.interrupted` hears the close: the name says that the
    /// process closes a turn its session ended in as interrupted, without routing it. A resident
    /// process that does not advertise it answers a close too, but then reads that turn back as
    /// finished and sends its last message as the answer. Left open, such a process does that at
    /// the session's next delivery, as it did before. The decoder's own process is asked, which
    /// may be draining.
    pub(super) async fn close_decoder(&mut self) -> Option<String> {
        if self.generation == 0 {
            return None;
        }
        // A decoder that is not closed stays open in its process, and `open` keeps saying so.
        if self.open && self.core.advertised_by(self.generation, ROOM_INTERRUPTED) {
            self.open = false;
            let request = json!({"kind": "decoder.close", "decoderId": self.decoder_id});
            let route = Route::Holder(self.generation);
            // `open` turns false before the answer, so the session's end never waits twice. A
            // process that does not answer keeps the decoder, which no run uses again once its
            // session ended; the resident process releases it by its own rules, such as at its
            // bound of 256, and by the exit report's `decoderId` once a core reads it.
            let _ = self
                .core
                .ask_along(request, CLOSE_DEADLINE, route, false)
                .await;
        }
        (self.in_turn, self.mid_line, self.held) = (false, false, None);
        (self.streaming, self.asking) = (false, false);
        Some(self.decoder_id.clone())
    }
}
