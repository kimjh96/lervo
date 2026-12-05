//! Reading the provider's output through the resident process, one chunk at a time.

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::Decoded;
use serde_json::json;

use super::{Carries, LinkDecoder};
use crate::OUTPUT_CHUNK_BYTES;

impl LinkDecoder {
    /// Reads `bytes` of the provider's output a chunk at a time, waiting for each answer. A late
    /// answer to earlier output goes first; with no `bytes`, only it is read.
    pub(super) async fn read(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        let started = tokio::time::Instant::now();
        // One that does not come within the read's budget is lost, so new output does not wait
        // behind it any longer.
        if self.waits_late() {
            let wait = self.core.patience.next_wait(Duration::ZERO);
            let _ = tokio::time::timeout(wait, self.late_came()).await;
        }
        let (mut all, again) = self.take_late();
        let mut chunks: Vec<&[u8]> = again.as_deref().into_iter().collect();
        chunks.extend(bytes.chunks(OUTPUT_CHUNK_BYTES));
        for (index, chunk) in chunks.iter().copied().enumerate() {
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
                Err(failure) => {
                    // A late answer still counts, and shows when it comes; the rest of the output
                    // goes unread.
                    if let Some(late) = self.late.as_mut() {
                        late.chunk = chunk.to_vec();
                    }
                    if self.late.is_none() || index + 1 < chunks.len() {
                        all.extend(self.lost(&failure));
                    }
                    break;
                }
            }
        }
        all
    }
}
