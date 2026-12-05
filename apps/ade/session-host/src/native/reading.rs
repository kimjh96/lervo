//! What the provider wrote, read through the decoder, and an answer to earlier output that the
//! decoder stopped waiting for and that came after all.

use std::ops::ControlFlow;

use lervo_session_core::ports::StreamDecoder;
use lervo_session_stream::StreamProcess;

use super::Native;

impl<D: StreamDecoder> Native<D> {
    /// Reads `bytes` of the provider's output, or with none only the late answer, and applies what
    /// was decoded. It breaks when the session is forced to end meanwhile.
    pub(super) async fn read(
        &mut self,
        process: &mut StreamProcess,
        bytes: &[u8],
    ) -> ControlFlow<()> {
        let brake = self.brake.clone();
        let decoded = tokio::select! {
            biased;
            decoded = self.decoder.output(bytes) => decoded,
            _ = brake.forced() => return ControlFlow::Break(()),
        };
        // The core's own answers, such as allowing a tool, go before anything else, since the
        // provider waits on them.
        let replies = self.decoder.take_replies();
        if !replies.is_empty() {
            let _ = process.input(&replies).await;
        }
        self.apply(decoded);
        self.deliver_waiting(process).await;
        ControlFlow::Continue(())
    }
}
