//! Closing a stream decoder once its session's process has ended (ADE core link, "Requests and
//! responses").

use serde_json::json;

use super::LinkDecoder;
use crate::CLOSE_DEADLINE;
use crate::link::Route;

impl LinkDecoder {
    /// Sends `decoder.close` to the process the decoder is open on, which forgets the decoder,
    /// and lets go of that process. The resident process keeps at most 256 decoders and frees one
    /// only when it is closed, so a decoder left open after its session ended would count against
    /// every later session. A decoder that never opened, or whose process ended, has nothing to
    /// close. The answer is the decoder's ID whenever a resident process opened it.
    pub(super) async fn close_decoder(&mut self) -> Option<String> {
        if self.generation == 0 {
            return None;
        }
        if std::mem::take(&mut self.open) {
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
