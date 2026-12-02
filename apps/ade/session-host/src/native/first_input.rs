//! The first instruction of a native session: the user's message, or the turn delivered to an agent
//! that joined with it (Lervo ADE rooms, "The core link and the session host").

use lervo_session_core::ports::StreamDecoder;
use lervo_session_stream::StreamProcess;

use super::Native;

impl<D: StreamDecoder> Native<D> {
    /// Sends the session's first instruction, if it has one. A joining agent's is the turn
    /// delivered to it, shown as its sender's; a decoder that cannot carry images still gets the
    /// instruction.
    pub(super) async fn send_first_input(&mut self, process: &mut StreamProcess) {
        let Some(text) = self.initial_input.take() else {
            return;
        };
        let images = std::mem::take(&mut self.initial_images);
        if let Some(delivery) = self.initial_delivery.take() {
            self.deliver_turn(process, delivery, text).await;
            return;
        }
        let (bytes, decoded) = match self.encode(&text, &images).await {
            Ok(encoded) => encoded,
            Err(_) => self.decoder.send(&text).await,
        };
        if process.input(&bytes).await.is_ok() {
            self.apply(decoded);
        }
    }
}
