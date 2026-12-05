//! Reading the provider's output through the resident process, one chunk at a time.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::Decoded;
use serde_json::json;

use super::{Carries, LinkDecoder, answer};
use crate::OUTPUT_CHUNK_BYTES;

impl LinkDecoder {
    /// Reads `bytes` of the provider's output a chunk at a time, waiting for each answer.
    pub(super) async fn read(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        let mut all = Vec::new();
        let started = tokio::time::Instant::now();
        for chunk in bytes.chunks(OUTPUT_CHUNK_BYTES) {
            self.output_wait = self.core.patience.next_wait(started.elapsed());
            let request = json!({
                "kind": "decoder.output",
                "decoderId": self.decoder_id,
                "data": STANDARD.encode(chunk),
            });
            let asked = tokio::time::Instant::now();
            match self.decode(request, Carries::Nothing).await {
                Ok((decoded, replies, pin)) => {
                    self.track(&decoded, Some(!chunk.ends_with(b"\n")), pin);
                    // Replies that are not Base64 are lost; the provider then asks again or
                    // waits for the person's next message.
                    if let Some(bytes) = replies.and_then(|input| STANDARD.decode(input).ok()) {
                        self.replies.extend(bytes);
                    }
                    all.extend(decoded);
                    let slow = asked.elapsed() > self.core.patience.slow;
                    all.extend(self.stretch.answered(slow));
                }
                // The output went undecoded, so what the decoder last reported may no longer hold.
                Err(failure) => {
                    all.extend(self.stretch.failed().then(|| answer::unavailable(&failure)));
                    all.push(Decoded::Reset { lost: true });
                    break;
                }
            }
        }
        all
    }
}
