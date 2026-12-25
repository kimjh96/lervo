//! `decoder.output` answers that come later than their read waits (ADE core link, "Requests and
//! responses"). The resident process holds the output it was given and answers it when it can, so
//! each answer still counts, in the order the output was sent. On 2026-12-04 the session host
//! dropped such answers under load, one of them held a turn's end, and four sessions waited for
//! turns that had finished: they took no delivered turn until the session host restarted
//! (pli_809926fe). A turn whose output is lost for good ends once its provider stays quiet.

use std::collections::VecDeque;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::{Decoded, Failure, FailureCode};
use lervo_session_core::status::SessionEvent;
use lervo_session_protocol::core_link::CoreLinkResponse;
use tokio::task::JoinHandle;
use tokio::time::Instant;

use super::{Answered, LinkDecoder, answer};
use crate::failures;
use crate::link::{LinkError, Pin};
use crate::queued::Waiting;

/// How long a late answer is waited for. A process that has not answered by then is taken as
/// having lost the output.
pub(super) const LATE_ANSWER: Duration = Duration::from_secs(10 * 60);

type Asked = Result<(CoreLinkResponse, u64), LinkError>;

/// A request until its answer comes, in a task of its own that the session may wait on beside its
/// other work; what the process answered; the answer to a request sent behind a late one, and
/// whether it was slow, which waits for that one; or output behind a late one that was not sent,
/// because its decoder had to open anew, and is read again from there.
enum Answer {
    Waiting(JoinHandle<Asked>),
    Came(Box<Asked>),
    Behind(Result<Answered, Failure>, bool),
    Again,
}

/// One `decoder.output` request whose answer waits to be read in order.
struct Kept {
    answer: Answer,
    /// Keeps the process that holds the output running until the answer is read.
    pin: Option<Pin>,
    /// The output it carries, read again when its process ended before it answered.
    chunk: Vec<u8>,
}

/// The output requests that wait to be read, oldest first, and what a lost one left.
#[derive(Default)]
pub(super) struct Late {
    queue: VecDeque<Kept>,
    /// Output to read again on the process running now, oldest first.
    again: Vec<Vec<u8>>,
    /// When a turn whose output was lost counts as ended, unless its provider writes again or a
    /// question waits for the owner.
    unsure: Option<Instant>,
    /// A question waits for the owner, so the provider's quiet says nothing of its turn.
    question: bool,
    /// What was read before a message went out and has not been shown yet.
    read: Vec<Decoded>,
}

impl Late {
    /// Whether no output waits to be decoded or shown.
    pub(super) fn is_empty(&self) -> bool {
        self.queue.is_empty() && self.again.is_empty() && self.read.is_empty()
    }

    /// Whether the running turn may have ended in output that was lost.
    pub(super) fn is_unsure(&self) -> bool {
        self.unsure.is_some()
    }
}

impl LinkDecoder {
    /// Keeps `waiting`, a `decoder.output` request that did not answer in time.
    pub(super) fn keep_late(&mut self, waiting: Waiting<Asked>, pin: Option<Pin>) -> Failure {
        self.late.queue.push_back(Kept {
            answer: Answer::Waiting(tokio::spawn(waiting)),
            pin,
            chunk: Vec::new(),
        });
        Failure::new(FailureCode::ApplicationTimeout)
    }

    /// Keeps output behind a late request that could not go to the decoder that holds it. Sent
    /// alone to a decoder opened anew, it would be decoded without what came before it, and once
    /// more when everything from the late request is read again: the core's work link keeps its
    /// state by session, so a turn's end in it would count twice (Bora, pli_c5e7a618).
    pub(super) fn keep_again(&mut self) -> Failure {
        self.late.queue.push_back(Kept {
            answer: Answer::Again,
            pin: None,
            chunk: Vec::new(),
        });
        Failure::new(FailureCode::ApplicationUnavailable)
    }

    /// Whether output waits to be read again.
    pub(super) fn reads_again(&self) -> bool {
        !self.late.again.is_empty()
    }

    /// Puts `rest`, output after what waits to be read again, behind it.
    pub(super) fn read_again_after(&mut self, rest: &[&[u8]]) {
        self.late
            .again
            .extend(rest.iter().map(|chunk| chunk.to_vec()));
    }

    /// How many requests wait to be read.
    pub(super) fn kept(&self) -> usize {
        self.late.queue.len()
    }

    /// Notes the output the newest kept request carries.
    pub(super) fn kept_chunk(&mut self, chunk: &[u8]) {
        if let Some(kept) = self.late.queue.back_mut() {
            kept.chunk = chunk.to_vec();
        }
    }

    /// Queues the answer to `chunk`, which was sent behind a late request, for after it.
    pub(super) fn keep_behind(
        &mut self,
        answered: Result<Answered, Failure>,
        chunk: &[u8],
        slow: bool,
    ) {
        self.late.queue.push_back(Kept {
            answer: Answer::Behind(answered, slow),
            pin: None,
            chunk: chunk.to_vec(),
        });
    }

    /// The provider wrote, so a turn whose output was lost is not over yet.
    pub(super) fn heard_provider(&mut self) {
        if self.late.unsure.is_some() {
            self.late.unsure = Some(Instant::now() + self.core.patience.quiet);
        }
    }

    /// The provider waits for the owner's answer, however long that takes: until
    /// [`Self::question_over`], its quiet ends no turn (Nari on #2391).
    pub(super) fn question_waits(&mut self) {
        self.late.question = true;
    }

    /// The provider owes the next word again, since the owner answered or stopped the turn, or the
    /// process that knew the question went: a turn whose output was lost is quiet from now on.
    pub(super) fn question_over(&mut self) {
        if std::mem::take(&mut self.late.question) {
            self.heard_provider();
        }
    }

    fn front_waits(&self) -> bool {
        matches!(
            self.late.queue.front(),
            Some(Kept {
                answer: Answer::Waiting(_),
                ..
            })
        )
    }

    /// Resolves once there is something to read without new output: the oldest kept answer, output
    /// to read again, or the end of a lost turn's quiet. Dropping this future loses nothing, so the
    /// session may wait on it beside its other work. With nothing kept it never resolves.
    pub(super) async fn late_came(&mut self) {
        if !self.late.again.is_empty() || !self.late.queue.is_empty() && !self.front_waits() {
            return;
        }
        let unsure = self
            .late
            .unsure
            .filter(|_| self.in_turn && !self.late.question);
        match (self.late.queue.front_mut(), unsure) {
            (Some(kept), _) => {
                if let Answer::Waiting(waiting) = &mut kept.answer {
                    // A task that ended without an answer lost it, as a process that never answers.
                    let came = waiting.await.unwrap_or(Err(LinkError::Timeout));
                    kept.answer = Answer::Came(Box::new(came));
                }
            }
            (None, Some(at)) => tokio::time::sleep_until(at).await,
            (None, None) => std::future::pending().await,
        }
    }

    /// Reads every kept answer that came, oldest first, up to one that still waits, and ends a lost
    /// turn whose quiet ran out. Output to read again waits in `again`.
    pub(super) fn take_late(&mut self) -> Vec<Decoded> {
        let mut all = Vec::new();
        while !self.front_waits() {
            let Some(kept) = self.late.queue.pop_front() else {
                break;
            };
            let (answered, slow) = match kept.answer {
                Answer::Waiting(_) => continue,
                Answer::Again => {
                    self.read_again_from(kept.chunk);
                    break;
                }
                Answer::Behind(answered, slow) => (answered, slow),
                Answer::Came(came) => match self.came(*came) {
                    Some(answered) => (answered, true),
                    None => {
                        self.read_again_from(kept.chunk);
                        break;
                    }
                },
            };
            all.extend(self.answered(answered, &kept.chunk, kept.pin, slow));
        }
        let quiet_over =
            !self.late.question && self.late.unsure.is_some_and(|at| at <= Instant::now());
        if quiet_over && self.late.queue.is_empty() {
            self.late.unsure = None;
            all.extend(self.end_unread());
        }
        all
    }

    /// Reads `chunk` again on the process running now, and every output sent after it with it, in
    /// order: their answers came from a decoder that never had `chunk`, and applying them first put
    /// the output out of order and decoded a line cut between chunks without its start (Orin on
    /// #1184). The decoder opens anew for them, so nothing it read before counts twice.
    fn read_again_from(&mut self, chunk: Vec<u8>) {
        self.late.again.push(chunk);
        for rest in self.late.queue.drain(..) {
            if let Answer::Waiting(waiting) = &rest.answer {
                waiting.abort();
            }
            self.late.again.push(rest.chunk);
        }
        self.open = false;
    }

    /// What a late answer means, or `None` when its process ended or forgot the decoder before it
    /// answered, so its output is read again, as `decode` sends a request again.
    fn came(&mut self, came: Asked) -> Option<Result<Answered, Failure>> {
        let failure = match came {
            Ok((CoreLinkResponse::DecoderDecodedResponse(response), _)) => {
                let (answered, input) = answer::decoded(response);
                let reset = self.reset.take().map(|lost| Decoded::Reset { lost });
                let decoded = reset.into_iter().chain(answered).collect();
                return Some(Ok((decoded, input, None)));
            }
            Err(LinkError::Replaced | LinkError::Unavailable) => {
                self.open = false;
                return None;
            }
            Ok((CoreLinkResponse::CoreFailedResponse(response), _))
                if response.code.as_str() == "decoder_not_found" =>
            {
                self.open = false;
                return None;
            }
            Ok((CoreLinkResponse::CoreFailedResponse(response), _)) => {
                failures::from_core(&response.code, None)
            }
            Ok(_) => Failure::new(FailureCode::ApplicationFailed),
            Err(error) => failures::from_link(&error),
        };
        Some(Err(failure))
    }

    /// Takes the answer to `chunk`: what it decoded, and the replies the provider waits on.
    pub(super) fn answered(
        &mut self,
        answered: Result<Answered, Failure>,
        chunk: &[u8],
        kept_pin: Option<Pin>,
        slow: bool,
    ) -> Vec<Decoded> {
        let (mut decoded, replies, pin) = match answered {
            Ok(answered) => answered,
            Err(failure) => return self.lost(&failure, chunk),
        };
        self.track(&decoded, Some(!chunk.ends_with(b"\n")), pin.or(kept_pin));
        let turn_changed = decoded.iter().any(|event| {
            matches!(
                event,
                Decoded::Status(SessionEvent::TurnStarted | SessionEvent::TurnFinished)
            )
        });
        if turn_changed {
            self.late.unsure = None;
        }
        // Replies that are not Base64 are lost; the provider then asks again or waits for the
        // person's next message.
        if let Some(bytes) = replies.and_then(|input| STANDARD.decode(input).ok()) {
            self.replies.extend(bytes);
        }
        decoded.extend(self.stretch.answered(slow));
        decoded
    }

    /// `chunk` went undecoded, so what the decoder last reported may no longer hold; only where
    /// its lines end is known. Only the first failure of a stretch is shown.
    fn lost(&mut self, failure: &Failure, chunk: &[u8]) -> Vec<Decoded> {
        self.track(&[], Some(!chunk.ends_with(b"\n")), None);
        self.doubt_turn();
        let shown = self.stretch.failed().then(|| answer::unavailable(failure));
        shown
            .into_iter()
            .chain([Decoded::Reset { lost: true }])
            .collect()
    }

    /// A running turn may have ended in output that was lost, so it counts as ended once its
    /// provider stays quiet.
    pub(super) fn doubt_turn(&mut self) {
        if self.in_turn {
            self.late.unsure = Some(Instant::now() + self.core.patience.quiet);
        }
    }

    /// The output to read again, oldest first.
    pub(super) fn take_again(&mut self) -> Vec<Vec<u8>> {
        std::mem::take(&mut self.late.again)
    }

    /// Reads, before a message goes out, the answers that already came and the output to read
    /// again. Read after it, output a process that ended had not answered opened the decoder
    /// anew a second time, and the message's turn was lost with the decoder it opened (Bora,
    /// pli_2466513e). What is read is shown with the message, or with the next read.
    pub(super) async fn read_before_send(&mut self) {
        for kept in &mut self.late.queue {
            if let Answer::Waiting(waiting) = &mut kept.answer
                && waiting.is_finished()
            {
                let came = waiting.await.unwrap_or(Err(LinkError::Timeout));
                kept.answer = Answer::Came(Box::new(came));
            }
        }
        if self.late.again.is_empty() && (self.late.queue.is_empty() || self.front_waits()) {
            return;
        }
        let read = self.read(&[]).await;
        self.late.read.extend(read);
    }

    /// What was read before a message went out, once.
    pub(super) fn take_read(&mut self) -> Vec<Decoded> {
        std::mem::take(&mut self.late.read)
    }
}
