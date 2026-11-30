//! The native conversation's actor: the provider's structured stream, decoded by the core's
//! adapter into conversation items that the index stores and subscribers receive.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::pin::Pin;
use std::time::Duration;

use lervo_session_core::paging::item_id;
use lervo_session_core::status::{EndReason, SessionEvent};
use lervo_session_core::transcript::{Change, Content, Input, Transcript, coalesce};
use lervo_session_protocol::codec::encode;
use lervo_session_protocol::{HostMessage, Identifier, RequestFailedMessageCode};
use lervo_session_stream::StreamProcess;
use tokio::sync::mpsc;
use tokio::time::Sleep;

use crate::images;
use crate::index::Index;
use crate::items::to_wire;
use crate::messages;
use crate::rooms::RoomWork;
use crate::session::{Command, Fanout, Reply, linger, undelivered};
use lervo_session_core::ports::{Decoded, Failure, SentImage, StreamDecoder};

mod prepare;
mod range;

pub(crate) use prepare::{IndexPlace, StartError, prepare};

/// How long a provider may run after closing its output before the session host stops it.
const EXIT_GRACE: Duration = Duration::from_secs(5);
/// How long a provider asked to end with SIGTERM may take to run its own shutdown, such as its
/// session-end hook, before the session host kills it. It stays below the lifecycle's 10-second
/// stop deadline, so a mode switch never times out on a slow hook; a hook cut short leaves the
/// end to the exit report.
const STOP_GRACE: Duration = Duration::from_secs(8);

/// How long a session no one shows and no work holds keeps its provider running (Lervo ADE
/// sessions, "Idle sessions"). Each provider process holds about 150 MB; reopening the
/// conversation resumes the session, and a mention joins the agent again.
const IDLE_STOP: Duration = Duration::from_secs(10 * 60);

/// Called once with the provider's exit code, or none after a signal, when its process ended.
pub(crate) type ExitReport = Box<dyn FnOnce(Option<u8>) + Send>;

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
    /// It also hears of each delivery this session took and did not write.
    deliveries: mpsc::UnboundedSender<RoomWork>,
    /// The delivery the first instruction performs, for an agent that joined with it.
    initial_delivery: Option<String>,
    /// Between a turn's start and its finish; a delivered turn waits until the turn ends.
    in_turn: bool,
    /// Delivered turns waiting for the running turn, oldest first.
    waiting: VecDeque<(String, String)>,
}

impl<D: StreamDecoder> Native<D> {
    /// The bytes and items of the user's message. Its images are kept beside the index first, so
    /// the message's marks name images `image.read` can return.
    async fn encode(
        &mut self,
        text: &str,
        images: &[SentImage],
    ) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        if images.is_empty() {
            return Ok(self.decoder.send(text).await);
        }
        images::keep(&self.directory, images);
        self.decoder.send_with_images(text, images).await
    }

    async fn run(mut self, mut process: StreamProcess, mut commands: mpsc::Receiver<Command>) {
        self.fanout.change(SessionEvent::Launched);
        if let Some(text) = self.initial_input.take() {
            let images = std::mem::take(&mut self.initial_images);
            // A joining agent's first instruction is the turn delivered to it, shown as its
            // sender's; a decoder that cannot carry images still gets the instruction.
            let delivery = self.initial_delivery.take();
            let encoded = match &delivery {
                Some(delivery) => self.decoder.send_delivery(&text, delivery).await,
                None => match self.encode(&text, &images).await {
                    Ok(encoded) => encoded,
                    Err(_) => self.decoder.send(&text).await,
                },
            };
            if process.input(&encoded.0).await.is_ok() {
                self.apply(encoded.1);
            } else if let Some(delivery) = delivery {
                self.unwritten(delivery);
            }
        }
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
        loop {
            let rests = !stopped
                && !self.fanout.attended()
                && !self.in_turn
                && !self.fanout.needs_user()
                && self.waiting.is_empty();
            if rests && !idle_armed {
                idle.as_mut().reset(tokio::time::Instant::now() + IDLE_STOP);
            }
            idle_armed = rests;
            tokio::select! {
                output = process.output() => match output {
                    Ok(Some(bytes)) => {
                        let decoded = self.decoder.output(&bytes).await;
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
                        let encoded = self.encode(&text, &images).await;
                        self.write_answered(&mut process, encoded, &request, &reply, messages::sent).await;
                    }
                    Some(Command::Deliver { delivery_id, text }) => {
                        self.waiting.push_back((delivery_id, text));
                        self.deliver_waiting(&mut process).await;
                    }
                    Some(Command::Interrupt { request, reply }) => {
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
        // The turns that waited for a running turn reach no provider now.
        for (delivery_id, _) in std::mem::take(&mut self.waiting) {
            self.unwritten(delivery_id);
        }
        process.close_input();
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
        if let Some(report) = self.on_exit.take() {
            report(code);
        }
        let exited_cleanly = exit.ok().map(|exit| exit.success);
        self.fanout.change(SessionEvent::Exited(EndReason::of_exit(
            stopped,
            exited_cleanly,
        )));
        // A session that rested until it stopped does not linger: the next attach finds none, and
        // the interface opens it again, which resumes the provider's session.
        if idled {
            undelivered(&mut commands)
                .into_iter()
                .for_each(|delivery| self.unwritten(delivery));
            return;
        }
        linger(&mut commands, |command| self.command(command)).await;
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
            // A delivery to an ended session is lost with it; the conversation's next mention
            // joins the agent again.
            Command::Deliver { delivery_id, .. } => self.unwritten(delivery_id),
            Command::Input(_) | Command::Resize { .. } | Command::Stop | Command::Release => {}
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
                if bytes.is_empty() || process.input(&bytes).await.is_ok() {
                    self.apply(decoded);
                    reply.send(answered(request, self.fanout.session()));
                } else {
                    reply.send(messages::failed(
                        request,
                        RequestFailedMessageCode::SessionEnded,
                    ));
                }
            }
            Err(failure) => reply.send(messages::core_failed(request, &failure)),
        }
    }

    /// Gives the session the oldest delivered turn once no turn runs. One at a time: the turn it
    /// starts holds the rest until it finishes.
    async fn deliver_waiting(&mut self, process: &mut StreamProcess) {
        if self.in_turn {
            return;
        }
        let Some((delivery_id, text)) = self.waiting.pop_front() else {
            return;
        };
        let (bytes, decoded) = self.decoder.send_delivery(&text, &delivery_id).await;
        if process.input(&bytes).await.is_ok() {
            // The turn counts as running from now, so a second delivery waits for it.
            self.in_turn = true;
            self.apply(decoded);
        } else {
            self.unwritten(delivery_id);
        }
    }

    /// Tells the delivery worker that this session took the delivery and did not write it, so
    /// the worker performs it when the core offers it again.
    fn unwritten(&self, delivery_id: String) {
        // The worker outlives every session; a host shutting down drops the note.
        let _ = self.deliveries.send(RoomWork::Unwritten(delivery_id));
    }

    /// Applies decoded events in order. Conversation changes between two status changes merge
    /// their deltas, so text never moves past a status message.
    fn apply(&mut self, decoded: Vec<Decoded>) {
        let mut pending = Vec::new();
        for decoded in decoded {
            match decoded {
                Decoded::Status(event) => {
                    self.flush(&mut pending);
                    match event {
                        SessionEvent::TurnStarted => self.in_turn = true,
                        SessionEvent::TurnFinished => self.in_turn = false,
                        _ => {}
                    }
                    self.fanout.change(event);
                }
                Decoded::Conversation(input) => pending.extend(self.transcript.apply(input)),
                Decoded::Delivery(mut delivery) => {
                    delivery
                        .source_session_id
                        .get_or_insert_with(|| self.fanout.session().as_str().to_owned());
                    // The worker outlives every session; a host shutting down drops the turn.
                    let _ = self.deliveries.send(RoomWork::Deliver(delivery));
                }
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

/// Asks the provider to end with SIGTERM, so it runs its own shutdown, such as a session-end
/// hook, and arms the kill that follows `STOP_GRACE` later. A provider that cannot be signalled
/// is killed at once.
async fn ask_to_end(process: &mut StreamProcess, kill: Pin<&mut Sleep>, armed: &mut bool) {
    if *armed {
        return;
    }
    if process.terminate().is_ok() {
        kill.reset(tokio::time::Instant::now() + STOP_GRACE);
        *armed = true;
    } else {
        let _ = process.kill().await;
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}
