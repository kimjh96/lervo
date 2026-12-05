//! Reading the provider's output through the resident process, one chunk at a time.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::Decoded;
use serde_json::json;

use super::{Carries, LinkDecoder};
use crate::OUTPUT_CHUNK_BYTES;

impl LinkDecoder {
    /// Reads `bytes` of the provider's output a chunk at a time, waiting for each answer up to the
    /// read's budget. Answers to earlier output that came late go first, and an answer that comes
    /// after the read stopped waiting is read later, in order (`late`). With no `bytes`, only what
    /// waits is read.
    pub(super) async fn read(&mut self, bytes: &[u8]) -> Vec<Decoded> {
        let started = tokio::time::Instant::now();
        if !bytes.is_empty() {
            self.heard_provider();
        }
        let mut all = self.take_read();
        all.extend(self.take_late());
        let again = self.take_again();
        let chunks = again
            .iter()
            .map(Vec::as_slice)
            .chain(bytes.chunks(OUTPUT_CHUNK_BYTES));
        let chunks: Vec<&[u8]> = chunks.collect();
        for (index, chunk) in chunks.iter().copied().enumerate() {
            self.output_wait = self.core.patience.next_wait(started.elapsed());
            let request = json!({
                "kind": "decoder.output",
                "decoderId": self.decoder_id,
                "data": STANDARD.encode(chunk),
            });
            let asked = tokio::time::Instant::now();
            let kept = self.kept();
            let answered = self.decode(request, Carries::Nothing).await;
            let slow = asked.elapsed() > self.core.patience.slow;
            if self.kept() > kept {
                // Its answer still counts, and is read when it comes.
                self.kept_chunk(chunk);
            } else if kept > 0 {
                self.keep_behind(answered, chunk, slow);
            } else {
                all.extend(self.answered(answered, chunk, None, slow));
            }
            all.extend(self.take_late());
            // The output that follows goes after what is read again, never before it.
            if self.reads_again() {
                self.read_again_after(&chunks[index + 1..]);
                break;
            }
        }
        all
    }
}
