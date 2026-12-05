//! A `decoder.output` answer that comes later than its read waits (ADE core link, "Requests and
//! responses"). The resident process holds the output it was given and answers it when it can, so
//! the answer still counts. On 2026-12-04 the session host dropped such answers under load, one of
//! them held a turn's end, and four sessions waited for turns that had finished: they took no
//! delivered turn until the session host restarted (pli_809926fe).

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::{Decoded, Failure, FailureCode};
use lervo_session_protocol::core_link::CoreLinkResponse;

use super::{LinkDecoder, answer};
use crate::failures;
use crate::link::{LinkError, Pin};
use crate::queued::Waiting;
use tokio::task::JoinHandle;

/// How long a late answer is kept for. A process that has not answered by then is taken as having
/// lost the output, as one that ended would.
pub(super) const LATE_ANSWER: Duration = Duration::from_secs(10 * 60);

type Asked = Result<(CoreLinkResponse, u64), LinkError>;

/// The request until its answer comes, then the answer. The request waits in a task of its own,
/// which the session may wait on beside its other work.
enum Answer {
    Waiting(JoinHandle<Asked>),
    Came(Box<Asked>),
}

/// A `decoder.output` request its read stopped waiting for.
pub(super) struct Late {
    answer: Answer,
    /// Keeps the process that holds the output running until the answer is read.
    pin: Option<Pin>,
    /// The output it carries, read again when its process ended before it answered.
    pub(super) chunk: Vec<u8>,
}

impl LinkDecoder {
    /// Keeps `waiting`, a `decoder.output` request that did not answer in time, and fails the read.
    pub(super) fn keep_late(&mut self, waiting: Waiting<Asked>, pin: Option<Pin>) -> Failure {
        self.late = Some(Late {
            answer: Answer::Waiting(tokio::spawn(waiting)),
            pin,
            chunk: Vec::new(),
        });
        Failure::new(FailureCode::ApplicationTimeout)
    }

    /// Whether a late request still waits for its answer.
    pub(super) fn waits_late(&self) -> bool {
        matches!(
            self.late,
            Some(Late {
                answer: Answer::Waiting(_),
                ..
            })
        )
    }

    /// Resolves once the late answer came, and keeps it. Dropping this future keeps the request
    /// waiting, so the session may wait on it beside everything else. Without one it never
    /// resolves.
    pub(super) async fn late_came(&mut self) {
        let Some(late) = self.late.as_mut() else {
            return std::future::pending().await;
        };
        if let Answer::Waiting(waiting) = &mut late.answer {
            // A task that ended without an answer lost it, as a process that never answers does.
            late.answer = Answer::Came(Box::new(waiting.await.unwrap_or(Err(LinkError::Timeout))));
        }
    }

    /// What the late answer decoded, and the output to read again when its process ended or forgot
    /// the decoder before it answered, as `decode` sends it again. One that never came is lost.
    pub(super) fn take_late(&mut self) -> (Vec<Decoded>, Option<Vec<u8>>) {
        let Some(late) = self.late.take() else {
            return (Vec::new(), None);
        };
        let Answer::Came(came) = late.answer else {
            return (
                self.lost(&Failure::new(FailureCode::ApplicationTimeout)),
                None,
            );
        };
        let failure = match *came {
            Ok((CoreLinkResponse::DecoderDecodedResponse(response), _)) => {
                let (answered, replies) = answer::decoded(response);
                let reset = self.reset.take().map(|lost| Decoded::Reset { lost });
                let mut decoded: Vec<Decoded> = reset.into_iter().chain(answered).collect();
                self.track(&decoded, Some(!late.chunk.ends_with(b"\n")), late.pin);
                if let Some(bytes) = replies.and_then(|input| STANDARD.decode(input).ok()) {
                    self.replies.extend(bytes);
                }
                decoded.extend(self.stretch.answered(true));
                return (decoded, None);
            }
            Err(LinkError::Replaced | LinkError::Unavailable) => {
                self.open = false;
                return (Vec::new(), Some(late.chunk));
            }
            Ok((CoreLinkResponse::CoreFailedResponse(response), _))
                if response.code.as_str() == "decoder_not_found" =>
            {
                self.open = false;
                return (Vec::new(), Some(late.chunk));
            }
            Ok((CoreLinkResponse::CoreFailedResponse(response), _)) => {
                failures::from_core(&response.code, None)
            }
            Ok(_) => Failure::new(FailureCode::ApplicationFailed),
            Err(error) => failures::from_link(&error),
        };
        (self.lost(&failure), None)
    }

    /// Output went undecoded, so what the decoder last reported may no longer hold. Only the first
    /// failure of a stretch is shown.
    pub(super) fn lost(&mut self, failure: &Failure) -> Vec<Decoded> {
        let shown = self.stretch.failed().then(|| answer::unavailable(failure));
        shown
            .into_iter()
            .chain([Decoded::Reset { lost: true }])
            .collect()
    }
}
