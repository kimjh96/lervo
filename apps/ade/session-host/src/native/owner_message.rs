//! A message of the owner's on its way to the provider (core link, "Turns the core starts"). The
//! core gets its number with it and hears what became of it, so a message that reached no provider
//! never looks like one the agent works on.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use lervo_session_core::ports::{
    Decoded, Failure, FailureCode, OwnerMessage, SentImage, StreamDecoder, TurnOutcome, TurnReport,
};
use lervo_session_core::transcript::{Content, Input};
use lervo_session_protocol::{HostMessage, Identifier, RequestFailedMessageCode};
use lervo_session_stream::StreamProcess;
use sha2::{Digest, Sha256};

use super::Native;
use crate::diagnostics::Field;
use crate::images;
use crate::messages;
use crate::rooms::{MESSAGE, NOT_WRITTEN, RoomWork};
use crate::session::{Command, Reply};
use crate::turns::Phase;

/// Hex digits of a message's number.
const DIGITS: usize = 24;

/// The notice of a first message that reached no provider.
const MESSAGE_NOT_GIVEN: &str = "message_not_given";

/// Why the owner's message reached no provider.
pub(super) enum NotGiven {
    /// The core gave nothing to write, or the owner pressed Stop after the message.
    Refused(Failure),
    /// The provider ended, or is being ended.
    Ended,
}

impl NotGiven {
    /// The answer that gives the interface its words back.
    pub(super) fn answer(&self, request: &Identifier) -> HostMessage {
        match self {
            Self::Refused(failure) => messages::core_failed(request, failure),
            Self::Ended => messages::failed(request, RequestFailedMessageCode::SessionEnded),
        }
    }
}

/// What the owner wrote, until the provider has it.
pub(super) struct HeldMessage {
    pub(super) request: Identifier,
    /// When the owner sent it, which it may have waited long after.
    pub(super) pressed_at_ms: u64,
    pub(super) text: String,
    pub(super) images: Vec<SentImage>,
    /// The number the interface gave it.
    pub(super) message_id: Option<String>,
    /// What it kept when it arrived (`Turns::stopped_since`).
    pub(super) arrived: u64,
    pub(super) reply: Reply,
}

impl HeldMessage {
    /// The message `command` brings; none for any other command.
    pub(super) fn of(command: Command) -> Option<Self> {
        let Command::Send {
            request,
            text,
            images,
            message_id,
            arrived,
            pressed_at_ms,
            reply,
        } = command
        else {
            return None;
        };
        Some(Self {
            request,
            pressed_at_ms,
            text,
            images,
            message_id,
            arrived,
            reply,
        })
    }

    /// The command that brings it to the session's next run, as it arrived here.
    pub(super) fn into_command(self) -> Command {
        Command::Send {
            request: self.request,
            text: self.text,
            images: self.images,
            message_id: self.message_id,
            arrived: self.arrived,
            pressed_at_ms: self.pressed_at_ms,
            reply: self.reply,
        }
    }
}

/// A number no other message of this user has.
pub(super) fn number(session: &str) -> String {
    static MADE: AtomicU64 = AtomicU64::new(0);
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    let nanoseconds = since.map_or(0, |since| since.as_nanos());
    let made = MADE.fetch_add(1, Ordering::Relaxed);
    let process = std::process::id();
    let digest = Sha256::digest(format!("{session} {process} {nanoseconds} {made}"));
    let hex = format!("{digest:x}");
    format!("{MESSAGE}{}", &hex[..DIGITS])
}

impl<D: StreamDecoder> Native<D> {
    /// Whether the turn that runs is being stopped.
    pub(super) fn stopping(&self) -> bool {
        let stopping = self.brake.stopping();
        stopping.is_some() && stopping == self.room.turns.turn(self.fanout.session().as_str())
    }

    /// Gives the provider what the owner wrote, in order. While the turn is being stopped it
    /// waits: a provider that does not stop is ended, and what it was given would end with it.
    pub(super) async fn give_held(&mut self, process: &mut StreamProcess) {
        while !self.stopping() && !self.brake.ending() {
            if self.held.is_empty() || self.waits_to_renew() {
                return;
            }
            let Some(held) = self.held.pop_front() else {
                return;
            };
            let (pressed, arrived) = (held.pressed_at_ms, held.arrived);
            let given = self
                .give_message(
                    process,
                    &held.text,
                    &held.images,
                    pressed,
                    held.message_id,
                    arrived,
                )
                .await;
            held.reply.send(match given {
                Ok(()) => messages::sent(&held.request, self.fanout.session()),
                Err(not_given) => not_given.answer(&held.request),
            });
        }
    }

    /// The provider ended first, so the interface gets the words back.
    pub(super) fn drop_held(&mut self) {
        for held in std::mem::take(&mut self.held) {
            held.reply.send(NotGiven::Ended.answer(&held.request));
        }
    }

    /// Gives the provider what the owner wrote in the app, under a new number, and shows it. A
    /// message the owner stopped after it `arrived` is not written: it would start the agent behind
    /// the stop. Words after it lift the stop when they arrive, which may be before this.
    pub(super) async fn give_message(
        &mut self,
        process: &mut StreamProcess,
        text: &str,
        images: &[SentImage],
        pressed_at_ms: u64,
        message_id: Option<String>,
        arrived: u64,
    ) -> Result<(), NotGiven> {
        let session = self.fanout.session().as_str().to_owned();
        let after_stop = || NotGiven::Refused(Failure::new(FailureCode::ApplicationTimeout));
        // The core has not heard of it, so there is nothing to take back.
        if self.room.turns.stopped_since(&session, arrived) {
            return Err(after_stop());
        }
        let message = OwnerMessage {
            id: message_id.unwrap_or_else(|| number(&session)),
            pressed_at_ms,
        };
        // The interface may ask after it from here, as after a restart.
        if self.decoder.takes_returns() {
            let turns = &self.room.turns;
            turns.reached(&message.id, &session, Phase::Asking).await;
        }
        let since = self.brake.asked();
        self.runs_ahead();
        // A stop during the save found no turn to give up. The core takes a message as the end of
        // a stop, so it is not asked for this one. A later stop finds the turn, and gives it up.
        if self.room.turns.stopped_since(&session, arrived) {
            self.runs_after_all();
            self.report_message(&message.id, Phase::Returned).await;
            return Err(after_stop());
        }
        // Kept beside the index first, so the message's marks name images `image.read` returns.
        if !images.is_empty() {
            self.keep_images(images);
        }
        let brake = self.brake.clone();
        let encoded = tokio::select! {
            biased;
            // The owner pressed Stop while the core was asked; the provider has nothing to stop.
            // First, so a stop that came while the images were kept leaves the core unasked.
            () = brake.abandoned(since) => Err(Failure::new(FailureCode::ApplicationTimeout)),
            encoded = self.decoder.send_message(text, images, &message) => encoded,
            _ = brake.forced() => Err(Failure::new(FailureCode::ApplicationTimeout)),
        };
        self.brake.arm(self.decoder.stop_input());
        if encoded.is_ok() {
            self.core_answered();
        }
        let given = match encoded {
            Err(failure) => Err(NotGiven::Refused(failure)),
            Ok(_) if self.room.turns.stopped_since(&session, arrived) || self.stopping() => {
                Err(after_stop())
            }
            Ok((bytes, decoded)) => {
                self.write_message(process, &bytes, &message.id)
                    .await
                    .map(|()| {
                        self.apply(decoded);
                    })
            }
        };
        if given.is_err() {
            self.runs_after_all();
            self.report_message(&message.id, Phase::Returned).await;
        }
        given
    }

    /// Keeps a message's images, and records each that is not kept, with whether a note of it
    /// was written: it will not show, and the message goes all the same.
    fn keep_images(&self, images: &[SentImage]) {
        for unkept in images::keep(&self.directory, images, &self.room.unnoted) {
            let fields = [
                ("session", Field::Code(self.fanout.session().as_str())),
                ("reason", Field::Code(&unkept.reason)),
                (
                    "noted",
                    Field::Code(if unkept.noted { "yes" } else { "no" }),
                ),
            ];
            self.diagnostics.record("session.image_unkept", &fields);
        }
    }

    async fn write_message(
        &mut self,
        process: &mut StreamProcess,
        bytes: &[u8],
        message: &str,
    ) -> Result<(), NotGiven> {
        let session = self.fanout.session().as_str().to_owned();
        if self.decoder.takes_returns() {
            // A message that cannot be saved still goes out: the core has its words.
            let turns = &self.room.turns;
            turns.reached(message, &session, Phase::Writing).await;
        }
        let brake = self.brake.clone();
        self.writes();
        let written = tokio::select! {
            biased;
            written = process.input(bytes) => written.is_ok(),
            _ = brake.forced() => false,
        };
        if !written {
            return Err(NotGiven::Ended);
        }
        self.given();
        self.stop_again().await;
        self.report_message(message, Phase::Written).await;
        Ok(())
    }

    /// Tells the core what became of the message, now and again until it heard.
    async fn report_message(&mut self, message: &str, phase: Phase) {
        if !self.decoder.takes_returns() {
            return;
        }
        let session = self.fanout.session().as_str().to_owned();
        self.room.turns.reached(message, &session, phase).await;
        let outcome = match phase {
            Phase::Written => TurnOutcome::Written,
            Phase::Asking | Phase::Writing | Phase::Returned | Phase::CutOff => {
                TurnOutcome::Returned(NOT_WRITTEN.to_owned())
            }
        };
        let report = TurnReport {
            id: message.to_owned(),
            session: Some(session),
            outcome,
        };
        // The worker outlives every session; a host shutting down tells the next core.
        let _ = self.room.work.send(RoomWork::Message(report));
    }

    /// Gives the provider the owner's choices for the agent's question.
    pub(super) async fn give_answer(
        &mut self,
        process: &mut StreamProcess,
        question: &str,
        answers: &BTreeMap<String, String>,
    ) -> Result<(), NotGiven> {
        let message = number(self.fanout.session().as_str());
        let brake = self.brake.clone();
        let answered = tokio::select! {
            biased;
            answered = self.decoder.answer(question, answers, &message) => answered,
            _ = brake.forced() => Err(Failure::new(FailureCode::ApplicationTimeout)),
        };
        let given = match answered {
            Err(failure) => Err(NotGiven::Refused(failure)),
            Ok((bytes, decoded)) => {
                let written = self.write_message(process, &bytes, &message).await;
                written.map(|()| self.apply(decoded))
            }
        };
        if given.is_err() {
            self.report_message(&message, Phase::Returned).await;
        }
        given
    }

    /// Asks the core how to stop the turn, and the provider to stop it. Nothing waits for either:
    /// a provider that does not stop is ended.
    pub(super) async fn ask_to_stop(&mut self, process: &mut StreamProcess) {
        let brake = self.brake.clone();
        let stopping = async {
            if let Ok((bytes, decoded)) = self.decoder.interrupt().await
                && process.input(&bytes).await.is_ok()
            {
                return decoded;
            }
            Vec::new()
        };
        let decoded = tokio::select! {
            biased;
            decoded = stopping => decoded,
            _ = brake.forced() => return,
        };
        self.apply(decoded);
    }

    /// Shows the first message of a conversation that reached no provider: no reply card has its
    /// words, so the conversation keeps them.
    pub(super) fn show_not_given(&mut self, text: String) {
        self.apply(vec![Decoded::Conversation(Input::Item {
            content: Content::UserMessage { text, images: None },
            created_at_ms: crate::clock::now_ms(),
        })]);
        self.notice(MESSAGE_NOT_GIVEN);
    }
}

#[cfg(test)]
mod tests {
    use super::number;

    #[test]
    fn numbers_each_message_once() {
        let numbers: std::collections::BTreeSet<_> = (0..100).map(|_| number("ses_a")).collect();
        assert_eq!(numbers.len(), 100);
        assert!(numbers.iter().all(|number| {
            let digits = number.strip_prefix("msg_").unwrap_or_default();
            digits.len() == 24
                && digits
                    .chars()
                    .all(|digit| "0123456789abcdef".contains(digit))
        }));
    }
}
