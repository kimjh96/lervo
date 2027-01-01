//! The native conversation's actor: the provider's structured stream, decoded by the core's
//! adapter into conversation items that the index stores and subscribers receive.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::time::Duration;

use lervo_session_core::signals::BackgroundCounts;
use lervo_session_core::status::SessionEvent;
use lervo_session_core::transcript::{Content, Transcript};
use lervo_session_protocol::RequestFailedMessageCode;
use lervo_session_stream::StreamProcess;
use tokio::sync::mpsc;

use crate::clock::now_ms;
use crate::diagnostics::Diagnostics;
use crate::index::Index;
use crate::items::to_wire;
use crate::messages;
use crate::rooms::Room;
use crate::session::{Command, Delivery, Fanout};
use deliveries::Outage;
use lervo_session_core::ports::{Decoded, SentImage, StreamDecoder};

mod brake;
mod carry;
mod changes;
mod deliveries;
mod ending;
mod finish;
mod first_input;
mod first_turn;
mod known;
mod owner_message;
mod prepare;
mod range;
mod reading;
mod renewal;
mod rest;
mod standing;

pub(crate) use brake::Brake;
pub(crate) use carry::{CarriedNative, adopt};
pub(crate) use deliveries::TURN_ENDED;
pub(crate) use first_input::FirstInput;
pub(crate) use first_turn::Outcome;
pub(crate) use prepare::{IndexPlace, StartError, Surroundings, prepare};
pub(crate) use standing::{Ask, Stood};

use ending::Ending;
use finish::{End, Leave};
use first_turn::FirstTurn;
use known::Known;
use owner_message::HeldMessage;
use renewal::Renewing;
use rest::{Holds, Rest};
use standing::Standing;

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
    diagnostics: Diagnostics,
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
    /// Who the first instruction is from.
    first_input: FirstInput,
    /// Between a turn's start and its finish; a delivered turn waits until the turn ends.
    in_turn: bool,
    /// Delivered turns waiting for the running turn, oldest first.
    waiting: VecDeque<Delivery>,
    /// What the owner wrote while the turn was being stopped, oldest first.
    held: VecDeque<HeldMessage>,
    /// What is known of a core that did not answer for the first of them.
    outage: Outage,
    /// Whether the run's provider finished a turn yet, which tells a start failure.
    first_turn: FirstTurn,
    /// What the provider started, and what its finished commands left.
    known: Known,
    /// Whether the provider starts again before the next turn.
    renewal: Renewing,
    /// What the session host asks before the next program takes over, and what this actor says.
    standing: Standing,
}

impl<D: StreamDecoder> Native<D> {
    /// Tells the provider what the session starts with, then follows it.
    async fn run(mut self, mut process: StreamProcess, commands: mpsc::Receiver<Command>) {
        self.fanout.change(SessionEvent::Launched);
        self.send_first_input(&mut process).await;
        self.follow(process, commands).await;
    }

    /// Follows the provider and the session's commands until the provider ends.
    async fn follow(mut self, mut process: StreamProcess, mut commands: mpsc::Receiver<Command>) {
        let mut stopped = false;
        let mut listening = true;
        // Armed once the provider is asked to end; it and what it started are killed then.
        let kill = tokio::time::sleep(Duration::ZERO);
        tokio::pin!(kill);
        let mut ending = Ending::default();
        // While the session rests: unattended, between turns, asking nothing, owed nothing.
        let mut rest = Rest::new();
        let mut leave = Leave::Lingers;
        // Wakes the loop when unconfirmed background work stops keeping the session from resting.
        let unheld = tokio::time::sleep(Duration::ZERO);
        tokio::pin!(unheld);
        loop {
            self.brake.arm(self.decoder.stop_input());
            self.give_held(&mut process).await;
            let leaves = !stopped && !ending.armed;
            let still = self.stand(&process, leaves, commands.is_empty()).await;
            // Work the provider left running would end with it.
            let holds = Holds {
                stopped,
                attended: self.fanout.attended(),
                in_turn: self.in_turn,
                background: self.fanout.holds_background(),
                needs_user: self.fanout.needs_user(),
                waiting: !self.waiting.is_empty(),
                held: !self.held.is_empty(),
            };
            self.fanout.occupied(holds.occupied());
            rest.note(holds);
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
                output = process.output(), if !still => match output {
                    Ok(Some(bytes)) => {
                        if self.read(&mut process, &bytes).await.is_break() {
                            break;
                        }
                        self.known.said();
                    }
                    Ok(None) | Err(_) => break,
                },
                // What it decoded may hold the turn's end, which delivered turns wait for.
                () = self.decoder.late(), if !still => {
                    if self.read(&mut process, &[]).await.is_break() {
                        break;
                    }
                }
                command = commands.recv(), if listening => match command {
                    Some(Command::Stop) => {
                        stopped = true;
                        // A session stopped while it starts again stays stopped.
                        leave = Leave::Lingers;
                        ending.ask(&mut process, &self.known, kill.as_mut()).await;
                    }
                    // A provider asked to end takes nothing more: it would end with it.
                    Some(command @ (Command::Send { .. } | Command::Deliver(_))) if stopped => {
                        self.keep_for_next(command, &leave);
                    }
                    Some(Command::Renew { agrees }) => {
                        if let Some(next) = self.agree_to_renew(agrees, stopped) {
                            stopped = true;
                            leave = Leave::Renews(next);
                            ending.ask(&mut process, &self.known, kill.as_mut()).await;
                        } else if !stopped {
                            self.give_waiting(&mut process).await;
                        }
                    }
                    Some(Command::RunOn) if !stopped => {
                        self.renewal.passes();
                        self.give_waiting(&mut process).await;
                    }
                    Some(Command::Send { request, text, images, message_id, arrived, pressed_at_ms, reply }) => {
                        if text.is_empty() && images.is_empty() {
                            reply.send(messages::failed(&request, RequestFailedMessageCode::MessageEmpty));
                            continue;
                        }
                        let held = HeldMessage { request, pressed_at_ms, text, images, message_id, arrived, reply };
                        self.held.push_back(held);
                        self.give_held(&mut process).await;
                    }
                    Some(Command::Deliver(delivery)) => {
                        self.waiting.push_back(delivery);
                        self.deliver_waiting(&mut process).await;
                    }
                    Some(Command::CoreReached) => {
                        self.outage.over();
                        self.deliver_waiting(&mut process).await;
                    }
                    Some(Command::OwnerStopped { ask }) => {
                        self.return_stopped();
                        if ask {
                            self.ask_to_stop(&mut process).await;
                        }
                    }
                    Some(Command::Answer { request, question, answers, reply }) => {
                        let answered = self.give_answer(&mut process, &question, &answers).await;
                        reply.send(match answered {
                            Ok(()) => messages::sent(&request, self.fanout.session()),
                            Err(not_given) => not_given.answer(&request),
                        });
                    }
                    Some(command) => self.command(command),
                    None => {
                        listening = false;
                        ending.ask(&mut process, &self.known, kill.as_mut()).await;
                    }
                },
                // Not its output either: what it started and the session host spares may hold it.
                () = &mut kill, if ending.armed => {
                    ending.kill(&mut process).await;
                    break;
                }
                () = self.standing.changed() => {}
                () = &mut unheld, if held_until.is_some() => {}
                () = rest.over() => {
                    // The provider ends as a stop ends it; the conversation and its index stay.
                    stopped = true;
                    leave = Leave::Rested;
                    ending.ask(&mut process, &self.known, kill.as_mut()).await;
                }
            }
        }
        self.finish(
            process,
            commands,
            End {
                stopped,
                leave,
                ending,
            },
        )
        .await;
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
            Command::Notice {
                code,
                parameters,
                created_at_ms,
            } => {
                let content = Content::LervoNotice { code, parameters };
                self.show_beside(content, created_at_ms.unwrap_or_else(now_ms));
            }
            Command::Deliver(delivery) => self.too_late(delivery),
            Command::OwnerStopped { .. }
            | Command::Input(_)
            | Command::Resize { .. }
            | Command::Stop
            | Command::Renew { .. }
            | Command::RunOn
            | Command::CoreReached
            | Command::Release => {}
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
                            self.known.turn_ended();
                        }
                        _ => {}
                    }
                    self.fanout.change(event);
                }
                Decoded::Conversation(input) => {
                    self.known.heard(&input);
                    pending.extend(self.transcript.apply(input));
                }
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
                    self.known.background_changed();
                    self.fanout.signal(|signals| signals.background(tasks))
                }
                Decoded::Reset { lost } => self.fanout.signal(|signals| signals.reopened(lost)),
            }
        }
        self.flush(&mut pending);
    }
}

#[cfg(test)]
mod tests;
