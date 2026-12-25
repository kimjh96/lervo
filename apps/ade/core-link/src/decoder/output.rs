//! Reading the provider's output through the resident process, one chunk at a time.

use std::collections::VecDeque;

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
    /// waits is read. While the decoder holds a replaced process, each line goes on its own, so
    /// the line after the one that frees it already reaches the current process.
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
        let mut chunks: VecDeque<&[u8]> = chunks.collect();
        while let Some(mut chunk) = chunks.pop_front() {
            if let Some(end) = self.line_end_to_move(chunk) {
                chunks.push_front(&chunk[end..]);
                chunk = &chunk[..end];
            }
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
                self.read_again_after(chunks.make_contiguous());
                break;
            }
        }
        all
    }

    /// Where the first line of `chunk` ends, when the decoder holds a replaced process and more
    /// follows that line in `chunk`. A turn's end in that rest then reaches the current process,
    /// never the replaced one (pli_394cf43f).
    fn line_end_to_move(&self, chunk: &[u8]) -> Option<usize> {
        if !self.open || !self.holding() || self.generation == self.core.link.current_generation() {
            return None;
        }
        let end = chunk.iter().position(|byte| *byte == b'\n')? + 1;
        (end < chunk.len()).then_some(end)
    }
}
