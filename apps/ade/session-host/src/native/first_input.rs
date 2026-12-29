//! The first instruction of a native session: the owner's message, the turn delivered to an agent
//! that joined with it (Lervo ADE rooms, "The core link and the session host"), or neither.

use lervo_session_core::ports::{FailureCode, StreamDecoder};
use lervo_session_stream::StreamProcess;

use super::Native;
use super::owner_message::NotGiven;
use crate::session::Delivery;

/// Who a session's first instruction is from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum FirstInput {
    /// The owner wrote it in the app to start the work or to bring the agent in. It keeps what
    /// it kept when it arrived, before the session was prepared (`Turns::stopped_since`).
    Owner { arrived: u64 },
    /// It performs this delivery, which keeps what it kept when it arrived.
    Delivery { delivery_id: String, arrived: u64 },
    /// Nobody wrote it in the app, such as what a conversation started elsewhere left to send.
    Other,
}

impl<D: StreamDecoder> Native<D> {
    /// Sends the session's first instruction, if it has one. A joining agent's is the turn
    /// delivered to it, shown as its sender's; a decoder that cannot carry images still gets the
    /// owner's words.
    pub(super) async fn send_first_input(&mut self, process: &mut StreamProcess) {
        // A session that continues has none to send, and the join gives it its images as a message.
        let images = std::mem::take(&mut self.initial_images);
        let Some(text) = self.initial_input.take() else {
            return;
        };
        match self.first_input.clone() {
            FirstInput::Delivery {
                delivery_id,
                arrived,
            } => {
                let delivery = Delivery {
                    delivery_id,
                    text,
                    arrived,
                };
                self.deliver_turn(process, delivery).await;
            }
            FirstInput::Owner { arrived } => {
                let pressed = super::now_ms();
                let mut given = self
                    .give_message(process, &text, &images, pressed, None, arrived)
                    .await;
                if let Err(NotGiven::Refused(failure)) = &given
                    && failure.code == FailureCode::ImagesUnsupported
                {
                    let without = self.give_message(process, &text, &[], pressed, None, arrived);
                    given = without.await;
                }
                if given.is_err() {
                    self.show_not_given(text);
                }
            }
            FirstInput::Other => self.send_unnumbered(process, &text).await,
        }
    }

    /// Sends a first instruction that is neither the owner's nor a delivered turn.
    async fn send_unnumbered(&mut self, process: &mut StreamProcess, text: &str) {
        self.runs_ahead();
        let brake = self.brake.clone();
        let (bytes, decoded) = tokio::select! {
            biased;
            encoded = self.decoder.send(text) => encoded,
            _ = brake.forced() => return,
        };
        if !bytes.is_empty() {
            self.writes();
        }
        let written = !bytes.is_empty() && process.input(&bytes).await.is_ok();
        if !written {
            self.runs_after_all();
        }
        if written || bytes.is_empty() {
            self.apply(decoded);
        }
    }
}
