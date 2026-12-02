//! The native conversation's actor: the provider's structured stream, decoded by the core's
//! adapter into conversation items that the index stores and subscribers receive.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::time::Duration;

use lervo_session_core::paging::item_id;
use lervo_session_core::signals::BackgroundCounts;
use lervo_session_core::status::{EndReason, SessionEvent};
use lervo_session_core::transcript::{Change, Content, Input, Transcript, coalesce};
use lervo_session_protocol::codec::encode;
use lervo_session_protocol::{HostMessage, Identifier, RequestFailedMessageCode};
use lervo_session_stream::StreamProcess;
use tokio::sync::mpsc;

use crate::images;
use crate::index::Index;
use crate::items::to_wire;
use crate::messages;
use crate::rooms::Room;
use crate::session::{Command, Fanout, Reply, linger, undelivered};
use deliveries::Outage;
use lervo_session_core::ports::{Decoded, Failure, SentImage, StreamDecoder};

mod brake;
mod deliveries;
mod ending;
mod first_input;
mod first_turn;
mod prepare;
mod range;

pub(crate) use brake::Brake;
pub(crate) use first_turn::Outcome;
pub(crate) use prepare::{IndexPlace, StartError, prepare};

use ending::ask_to_end;
use first_turn::FirstTurn;

/// How long the end of a provider that was ended waits for the core, which may be why.
const LONGEST_CLOSE: Duration = Duration::from_millis(200);
/// How long a provider may run after closing its output before the session host stops it.
const EXIT_GRACE: Duration = Duration::from_secs(5);
/// How long a session no one shows and no work holds keeps its provider running (Lervo ADE
/// sessions, "Idle sessions"). Each provider process holds about 150 MB; reopening the
/// conversation resumes the session, and a mention joins the agent again.
const IDLE_STOP: Duration = Duration::from_secs(10 * 60);

/// Called once with the provider's exit code, or none after a signal, when its process ended,
/// with the run's decoder and the counts of the work it still ran in the background.
pub(crate) type ExitReport =
    Box<dyn FnOnce(Option<u8>, Option<String>, Option<BackgroundCounts>) + Send>;

struct Native<D> {
    fanout: Fanout,
    /// The first instruction and its images, sent through the decoder once the provider runs.
    initial_input: Option<String>,
    initial_images: Vec<SentImage>,
    /// The session's index directory, which also keeps the images its messages carried.
    directory: PathBuf,
    transcript: Transcript,
    /// Damaged once storing failed; live items still flow, and ranges report the damage.
    index: Index,
    decoder: D,
    on_exit: Option<ExitReport>,
    /// Where the turns this session's mentions set off go: the session host's delivery worker.
    /// It also hears what became of each delivery this session took.
    room: Room,
    /// What a stop takes to the provider while this actor waits for the core.
    brake: Brake,
    /// The delivery the first instruction performs, for an agent that joined with it.
    initial_delivery: Option<String>,
    /// Between a turn's start and its finish; a delivered turn waits until the turn ends.
    in_turn: bool,
    /// Delivered turns waiting for the running turn, oldest first.
    waiting: VecDeque<(String, String)>,
    /// What is known of a core that did not answer for the first of them.
    outage: Outage,
    /// Whether the run's provider finished a turn yet, which tells a start failure.
    first_turn: FirstTurn,
}

impl<D: StreamDecoder> Native<D> {
    /// The bytes and items of the user's message. Its images are kept beside the index first, so
    /// the message's marks name images `image.read` can return.
    async fn encode(
        &mut self,
        text: &str,
        images: &[SentImage],
    ) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        self.runs_ahead();
        let encoded = if images.is_empty() {
            Ok(self.decoder.send(text).await)
        } else {
            images::keep(&self.directory, images);
            self.decoder.send_with_images(text, images).await
        };
        if !encoded.as_ref().is_ok_and(|(bytes, _)| !bytes.is_empty()) {
            self.runs_after_all();
        }
        encoded
    }

    async fn run(mut self, mut process: StreamProcess, mut commands: mpsc::Receiver<Command>) {
        self.fanout.change(SessionEvent::Launched);
        self.send_first_input(&mut process).await;
        let mut stopped = false;
        let mut listening = true;
        // Armed once the provider is asked to end; a provider still running then is killed.
        let kill = tokio::time::sleep(Duration::ZERO);
        tokio::pin!(kill);
        let mut kill_armed = false;
        // Armed while the session rests: unattended, between turns, asking nothing, owed nothing.
        let idle = tokio::time::sleep(IDLE_STOP);
        tokio::pin!(idle);
        let mut idle_armed = false;
        let mut idled = false;
        // Wakes the loop when unconfirmed background work stops keeping the session from resting.
        let unheld = tokio::time::sleep(Duration::ZERO);
        tokio::pin!(unheld);
        loop {
            self.brake.arm(self.decoder.stop_input());
            // Work the provider left running would end with it.
            let rests = !stopped
                && !self.fanout.attended()
                && !self.in_turn
                && !self.fanout.holds_background()
                && !self.fanout.needs_user()
                && self.waiting.is_empty();
            if rests && !idle_armed {
                idle.as_mut().reset(tokio::time::Instant::now() + IDLE_STOP);
            }
            idle_armed = rests;
            let held_until = self
                .fanout
                .background_deadline()
                .filter(|deadline| *deadline > tokio::time::Instant::now());
            if let Some(deadline) = held_until {
                unheld.as_mut().reset(deadline);
            }
            let brake = self.brake.clone();
            tokio::select! {
                // Not its output, which what it started may hold open.
                _ = brake.forced() => break,
                output = process.output() => match output {
                    Ok(Some(bytes)) => {
                        let brake = self.brake.clone();
                        let decoded = tokio::select! {
                            biased;
                            decoded = self.decoder.output(&bytes) => decoded,
                            _ = brake.forced() => break,
                        };
                        // The core's own answers, such as allowing a tool, go before anything
                        // else, since the provider waits on them.
                        let replies = self.decoder.take_replies();
                        if !replies.is_empty() {
                            let _ = process.input(&replies).await;
                        }
                        self.apply(decoded);
                        self.deliver_waiting(&mut process).await;
                    }
                    Ok(None) | Err(_) => break,
                },
                command = commands.recv(), if listening => match command {
                    Some(Command::Stop) => {
                        stopped = true;
                        ask_to_end(&mut process, kill.as_mut(), &mut kill_armed).await;
                    }
                    Some(Command::Send { request, text, images, reply }) => {
                        if text.is_empty() && images.is_empty() {
                            reply.send(messages::failed(&request, RequestFailedMessageCode::MessageEmpty));
                            continue;
                        }
                        let encoded = self.encode_unless_stopped(&text, &images).await;
                        self.write_answered(&mut process, encoded, &request, &reply, messages::sent).await;
                    }
                    Some(Command::Deliver { delivery_id, text }) => {
                        self.take_delivery(&mut process, delivery_id, text).await;
                    }
                    Some(Command::CoreReached) => {
                        self.outage.over();
                        self.deliver_waiting(&mut process).await;
                    }
                    Some(Command::OwnerStopped) => self.return_stopped(),
                    Some(Command::Interrupt { request, reply }) => {
                        self.return_stopped();
                        let encoded = self.decoder.interrupt().await;
                        self.write_answered(&mut process, encoded, &request, &reply, messages::interrupted).await;
                    }
                    Some(Command::Answer { request, question, answers, reply }) => {
                        let encoded = self.decoder.answer(&question, &answers).await;
                        self.write_answered(&mut process, encoded, &request, &reply, messages::sent).await;
                    }
                    Some(command) => self.command(command),
                    None => {
                        listening = false;
                        ask_to_end(&mut process, kill.as_mut(), &mut kill_armed).await;
                    }
                },
                () = &mut kill, if kill_armed => {
                    kill_armed = false;
                    let _ = process.kill().await;
                }
                () = &mut unheld, if held_until.is_some() => {}
                () = &mut idle, if idle_armed => {
                    // The provider ends as a stop ends it; the conversation and its index stay.
                    stopped = true;
                    idled = true;
                    idle_armed = false;
                    ask_to_end(&mut process, kill.as_mut(), &mut kill_armed).await;
                }
            }
        }
        self.apply(vec![Decoded::Conversation(Input::Finish)]);
        let forced = self.show_forced();
        stopped |= forced;
        let (unreported, failed_at_start) = self.first_turn.end();
        if let Some(outcome) = unreported {
            self.first_turn_ended(outcome);
        }
        self.set_turn(false);
        self.drop_waiting();
        process.close_input().await;
        let exit = match tokio::time::timeout(EXIT_GRACE, process.wait()).await {
            Ok(exit) => exit,
            Err(_) => {
                let _ = process.kill().await;
                process.wait().await
            }
        };
        let code = exit
            .as_ref()
            .ok()
            .and_then(|exit| exit.code)
            .and_then(|code| u8::try_from(code).ok());
        // The core forgets the decoder before it hears of the exit, so the exit's report finds
        // no turn that this run still follows.
        let decoder = if forced {
            let closing = tokio::time::timeout(LONGEST_CLOSE, self.decoder.close());
            closing.await.ok().flatten()
        } else {
            self.decoder.close().await
        };
        if let Some(report) = self.on_exit.take() {
            report(code, decoder, self.fanout.background_counts());
        }
        let exited_cleanly = exit.ok().map(|exit| exit.success);
        // A run that never finished a turn ends as failed, not as one that worked and exited.
        let reason = if failed_at_start && !stopped {
            EndReason::Failed
        } else {
            EndReason::of_exit(stopped, exited_cleanly)
        };
        self.fanout.change(SessionEvent::Exited(reason));
        // A session that rested until it stopped does not linger: the next attach finds none, and
        // the interface opens it again, which resumes the provider's session.
        if !idled {
            linger(&mut commands, |command| self.command(command)).await;
        }
        // A delivery still queued when the actor ends reaches no session.
        undelivered(&mut commands)
            .into_iter()
            .for_each(|delivery| self.too_late(delivery));
    }

    fn command(&mut self, command: Command) {
        match command {
            Command::Attach { mut subscriber, .. } => {
                // The open item is the only live state outside the index. Clients load stored
                // items with `conversation.range` and keep items by `itemId`, so repeats are safe.
                let mut replayed = true;
                if let Some(item) = self.transcript.open().and_then(to_wire) {
                    let message = messages::appended(
                        self.fanout.session(),
                        self.fanout.last_sequence(),
                        vec![item],
                    );
                    replayed = subscriber.control(self.fanout.session(), &message);
                }
                self.fanout.subscribe(subscriber, replayed);
            }
            Command::Detach { connection } => self.fanout.detach(connection),
            Command::Range(range) => self.range(range),
            Command::Send { request, reply, .. }
            | Command::Interrupt { request, reply }
            | Command::Answer { request, reply, .. } => {
                reply.send(messages::failed(
                    &request,
                    RequestFailedMessageCode::SessionEnded,
                ));
            }
            Command::Notice { code, parameters } => {
                self.apply(vec![Decoded::Conversation(Input::Item {
                    content: Content::LervoNotice { code, parameters },
                    created_at_ms: now_ms(),
                })])
            }
            Command::Deliver { delivery_id, .. } => self.too_late(delivery_id),
            Command::OwnerStopped
            | Command::Input(_)
            | Command::Resize { .. }
            | Command::Stop
            | Command::CoreReached
            | Command::Release => {}
        }
    }

    /// Writes what the decoder encoded for a request and answers it with `answered` once the
    /// provider has the bytes. Empty bytes, such as an interrupt with no turn running, need no
    /// write.
    async fn write_answered(
        &mut self,
        process: &mut StreamProcess,
        encoded: Result<(Vec<u8>, Vec<Decoded>), Failure>,
        request: &Identifier,
        reply: &Reply,
        answered: fn(&Identifier, &Identifier) -> HostMessage,
    ) {
        match encoded {
            Ok((bytes, decoded)) => {
                let brake = self.brake.clone();
                let written = tokio::select! {
                    biased;
                    written = process.input(&bytes), if !bytes.is_empty() => written.is_ok(),
                    _ = brake.forced(), if !bytes.is_empty() => false,
                    else => true,
                };
                if written {
                    self.stop_again().await;
                    self.apply(decoded);
                    reply.send(answered(request, self.fanout.session()));
                } else {
                    self.runs_after_all();
                    reply.send(messages::failed(
                        request,
                        RequestFailedMessageCode::SessionEnded,
                    ));
                }
            }
            Err(failure) => reply.send(messages::core_failed(request, &failure)),
        }
    }

    /// Applies decoded events in order. Conversation changes between two status changes merge
    /// their deltas, so text never moves past a status message.
    fn apply(&mut self, decoded: Vec<Decoded>) {
        let mut pending = Vec::new();
        for decoded in decoded {
            if let Some(outcome) = self.first_turn.observe(&decoded) {
                self.first_turn_ended(outcome);
            }
            match decoded {
                Decoded::Status(event) => {
                    self.flush(&mut pending);
                    match event {
                        SessionEvent::TurnStarted => self.set_turn(true),
                        SessionEvent::TurnFinished => {
                            self.set_turn(false);
                            self.outage.over();
                        }
                        _ => {}
                    }
                    self.fanout.change(event);
                }
                Decoded::Conversation(input) => pending.extend(self.transcript.apply(input)),
                Decoded::Delivery(mut delivery) => {
                    delivery
                        .source_session_id
                        .get_or_insert_with(|| self.fanout.session().as_str().to_owned());
                    self.send_delivery(delivery);
                }
                // Neither is a conversation change or a status change, so neither makes the
                // session look busy; the status carries them.
                Decoded::Activity(activity) => {
                    self.fanout.signal(|signals| signals.activity(activity))
                }
                Decoded::Background(tasks) => {
                    self.fanout.signal(|signals| signals.background(tasks))
                }
                Decoded::Reset { lost } => self.fanout.signal(|signals| signals.reopened(lost)),
            }
        }
        self.flush(&mut pending);
    }

    fn flush(&mut self, pending: &mut Vec<Change>) {
        for change in coalesce(std::mem::take(pending)) {
            self.change(change);
        }
    }

    fn change(&mut self, change: Change) {
        let message = match change {
            Change::Appended(item) | Change::Completed(item) => {
                let Some(wire) = to_wire(&item) else {
                    self.index.damage();
                    return;
                };
                if !item.streaming {
                    match encode(&wire) {
                        Ok(record) => self.index.append(item.position, record),
                        Err(_) => self.index.damage(),
                    }
                }
                let sequence = self.fanout.next_sequence();
                messages::appended(self.fanout.session(), sequence, vec![wire])
            }
            Change::Delta { position, text } => {
                let sequence = self.fanout.next_sequence();
                let Some(message) =
                    messages::delta(self.fanout.session(), sequence, &item_id(position), &text)
                else {
                    return;
                };
                message
            }
        };
        self.fanout.broadcast(&message);
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}
