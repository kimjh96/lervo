//! Closing a stream decoder once its session's process has ended (ADE core link, "Requests and
//! responses").

use serde_json::json;

use super::LinkDecoder;
use crate::link::Route;
use crate::{CLOSE_DEADLINE, ROOM_INTERRUPTED};

impl LinkDecoder {
    /// Sends `decoder.close` to the process the decoder is open on, which forgets the decoder,
    /// and lets go of that process. The resident process keeps at most 256 decoders and frees one
    /// only when it is closed, so a decoder left open after its session ended would count against
    /// every later session. A decoder that never opened, or whose process ended, has nothing to
    /// close. The answer is the decoder's ID whenever a resident process opened it.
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
            // A process that does not answer keeps the decoder; the session's end does not wait
            // longer for it.
            let _ = self
                .core
                .ask_along(request, CLOSE_DEADLINE, route, false)
                .await;
        }
        (self.in_turn, self.mid_line, self.held) = (false, false, None);
        Some(self.decoder_id.clone())
    }
}
