//! Client messages: each one becomes a session command, a lifecycle call, or a core request. The
//! protocol's types become the domain's here, and nowhere else in the session host.

use std::sync::Arc;

use lervo_session_core::paging::Direction;
use lervo_session_protocol::{
    ClientMessage, ConversationRangeMessageDirection, Identifier, RequestFailedMessageCode,
};

use crate::clock::now_ms;
use crate::host::Host;
use crate::images;
use crate::messages;
use crate::native::FirstInput;
use crate::session::{Command, Range, Reply};
use crate::stored_range::{self, StoredRange};
use crate::subscriber::{Output, Subscriber};
use lervo_session_core::ports::{Core, ROOM_JOIN, SentImage};
use serde_json::Value;

impl<C: Core> Host<C> {
    /// Handles one validated message from the connection behind `output`. Requests that wait on
    /// the core or on the lifecycle run on their own task, so they never hold up the connection's
    /// other messages.
    pub(crate) async fn handle(self: &Arc<Self>, output: &Output, message: ClientMessage) {
        let reply = Reply::new(output);
        match message {
            ClientMessage::HelloMessage(_) => {}
            ClientMessage::ApplicationCommandMessage(mut command) => {
                // An agent joining a conversation runs beside its lead, never as the workspace's
                // session (Lervo ADE rooms).
                let joins = command.command.as_str() == ROOM_JOIN;
                let starts = command.command.as_str() == "workspace.start";
                // What the owner's instruction keeps as it arrives, so a stop of the session while
                // it is prepared holds for it after later words lift that stop.
                let arrived = self.room.turns.arrived();
                // Images pasted with an instruction, or with the turn a join carries, go with that
                // message; the core gets the text alone.
                let images = if starts || joins {
                    images::take(&mut command.arguments)
                } else {
                    Vec::new()
                };
                // The owner's turn a join carries, for an agent the interface could not write to.
                let turn = joins
                    .then(|| command.arguments.get("instruction").and_then(Value::as_str))
                    .flatten()
                    .filter(|text| !text.is_empty())
                    .map(str::to_owned);
                let reply = reply.of_command(command.command.as_str());
                let host = Arc::clone(self);
                tokio::spawn(async move {
                    let request = command.request_id;
                    let arguments = if joins {
                        host.joining(command.arguments).await
                    } else {
                        command.arguments
                    };
                    match host.core.command(command.command.as_str(), arguments).await {
                        Err(failure) => reply.send(messages::core_failed(&request, &failure)),
                        Ok(outcome) => {
                            reply.send(messages::application_result(&request, outcome.result));
                            if let Some(mut launch) = outcome.launch {
                                launch.initial_images = images;
                                // Only a command that carries what the owner wrote gives it.
                                let first = if starts || turn.is_some() {
                                    FirstInput::Owner { arrived }
                                } else {
                                    FirstInput::Other
                                };
                                if !joins {
                                    reply.send(host.start(&request, &launch, first).await);
                                    return;
                                }
                                let (started, from_turn) =
                                    host.start_joined(&request, &launch, first).await;
                                reply.send(started);
                                // A session that continues did not start from the join's turn:
                                // the core answered with one that runs, or with one to resume.
                                // It takes the turn as the owner's message, or the turn would
                                // reach no session.
                                if let Some(text) = turn.filter(|_| !from_turn) {
                                    let images = launch.initial_images;
                                    host.say(&launch.session_id, request, text, images, reply)
                                        .await;
                                }
                            }
                        }
                    }
                });
            }
            ClientMessage::ImageReadMessage(read) => {
                let directory = self.indexes.join(read.session_id.as_str());
                let unnoted = Arc::clone(&self.room.unnoted);
                tokio::spawn(async move {
                    let id = read.image_id.to_string();
                    let found = {
                        let id = id.clone();
                        tokio::task::spawn_blocking(move || images::read(&directory, &id, &unnoted))
                            .await
                            .unwrap_or(images::Held::Unknown)
                    };
                    reply.send(messages::image_data(
                        &read.request_id,
                        &read.session_id,
                        &id,
                        found,
                    ));
                });
            }
            ClientMessage::MessageCheckMessage(check) => {
                let turns = Arc::clone(&self.room.turns);
                tokio::spawn(async move {
                    let id = check.message_id.to_string();
                    let outcome = turns.message_outcome(&id).await;
                    reply.send(messages::message_checked(&check.request_id, &id, outcome));
                });
            }
            ClientMessage::MessageReadMessage(read) => {
                let host = Arc::clone(self);
                tokio::spawn(async move {
                    let id = read.message_id.to_string();
                    reply.send(match host.core.read_message(&id).await {
                        Ok(text) => messages::message_text(&read.request_id, &id, &text),
                        Err(failure) => messages::core_failed(&read.request_id, &failure),
                    });
                });
            }
            ClientMessage::SessionOpenMessage(open) => {
                let host = Arc::clone(self);
                tokio::spawn(async move {
                    let mode = open.conversation_mode.map(messages::domain_mode);
                    reply.send(
                        host.open_workspace(&open.request_id, &open.workspace_id, mode)
                            .await,
                    );
                });
            }
            ClientMessage::SessionAttachMessage(attach) => {
                let subscriber = Subscriber::new(output.clone());
                let command = Command::Attach {
                    after_sequence: attach.after_sequence,
                    subscriber: if attach.follows == Some(true) {
                        subscriber.following()
                    } else {
                        subscriber
                    },
                };
                self.request(&attach.session_id, &attach.request_id, command, &reply)
                    .await;
            }
            ClientMessage::SessionsWatchMessage(_) => self.watch.watch(output.clone()),
            ClientMessage::SessionDetachMessage(detach) => {
                let connection = output.connection;
                self.send(&detach.session_id, Command::Detach { connection })
                    .await;
            }
            ClientMessage::SessionSendMessage(send) => {
                let arrived = self.go_on_for_owner(&send.session_id);
                let message_id = send.message_id.map(|number| number.to_string());
                let arrival = message_id.as_deref().map(|id| self.room.turns.arrives(id));
                let command = Command::Send {
                    request: send.request_id.clone(),
                    text: send.text.to_string(),
                    images: send
                        .images
                        .iter()
                        .map(|image| SentImage {
                            media_type: image.media_type.to_string(),
                            data: image.data.to_string(),
                        })
                        .collect(),
                    message_id,
                    arrived,
                    pressed_at_ms: now_ms(),
                    reply: Reply::new(output).of_message(arrival),
                };
                let kept = self.registry().keep_for_next(&send.session_id, command);
                if let Some(command) = kept {
                    self.request(&send.session_id, &send.request_id, command, &reply)
                        .await;
                }
            }
            ClientMessage::SessionInterruptMessage(interrupt) => {
                let (session, request) = (&interrupt.session_id, &interrupt.request_id);
                let answer = Reply::new(output);
                let (running, renews) = self.registry().native(session);
                if let Some(handle) = running {
                    self.stop_for_owner(session, &handle, request, answer).await;
                    return;
                }
                if renews {
                    self.stop_between_runs(session, request, answer).await;
                    return;
                }
                let command = Command::Interrupt {
                    request: request.clone(),
                    reply: answer,
                };
                self.request(session, request, command, &reply).await;
            }
            ClientMessage::SessionAnswerMessage(answer) => {
                self.go_on_for_owner(&answer.session_id);
                let command = Command::Answer {
                    request: answer.request_id.clone(),
                    question: answer.question_id.to_string(),
                    answers: answer
                        .answers
                        .iter()
                        .map(|(question, chosen)| (question.clone(), chosen.to_string()))
                        .collect(),
                    reply: Reply::new(output),
                };
                self.request(&answer.session_id, &answer.request_id, command, &reply)
                    .await;
            }
            ClientMessage::SessionResizeMessage(resize) => {
                let columns = u16::try_from(resize.columns.get()).unwrap_or(u16::MAX);
                let rows = u16::try_from(resize.rows.get()).unwrap_or(u16::MAX);
                self.send(&resize.session_id, Command::Resize { columns, rows })
                    .await;
            }
            ClientMessage::SessionStopMessage(stop) => {
                self.request(&stop.session_id, &stop.request_id, Command::Stop, &reply)
                    .await;
                let host = Arc::clone(self);
                let session = stop.session_id.clone();
                tokio::spawn(async move { host.end_unless_stopped(&session).await });
            }
            ClientMessage::ConversationRangeMessage(range) => {
                let anchor = range.anchor_item_id.map(|item| item.to_string());
                let direction = match range.direction {
                    ConversationRangeMessageDirection::Before => Direction::Before,
                    ConversationRangeMessageDirection::After => Direction::After,
                };
                let command = Command::Range(Range {
                    request: range.request_id.clone(),
                    anchor: anchor.clone(),
                    direction,
                    limit: range.limit.get(),
                    with_sequence: range.with_sequence == Some(true),
                    reply: Reply::new(output),
                });
                // A session that does not run answers from the index it left.
                if !self.send(&range.session_id, command).await {
                    let directory = self.indexes.join(range.session_id.as_str());
                    let stored = StoredRange {
                        request: range.request_id,
                        session: range.session_id,
                        anchor,
                        direction,
                        limit: range.limit.get(),
                        synced: range.synced == Some(true),
                    };
                    stored_range::answer(directory, stored, reply, self.diagnostics.clone());
                }
            }
        }
    }

    /// Forwards terminal input for `channel` to its session.
    pub(crate) async fn input(&self, channel: u32, bytes: Vec<u8>) {
        let session = self.registry().channels.get(&channel).cloned();
        if let Some(session) = session {
            self.send(&session, Command::Input(bytes)).await;
        }
    }

    /// Detaches `connection` from every session and from the watch.
    pub(crate) async fn detach_all(&self, connection: u64) {
        self.watch.unwatch(connection);
        let sessions: Vec<_> = self.registry().sessions.values().cloned().collect();
        for session in sessions {
            session.send(Command::Detach { connection }).await;
        }
    }

    async fn request(
        &self,
        session: &Identifier,
        request: &Identifier,
        command: Command,
        reply: &Reply,
    ) {
        if !self.send(session, command).await {
            reply.send(messages::failed(
                request,
                RequestFailedMessageCode::SessionNotFound,
            ));
        }
    }

    /// Sends `text` to the session as the owner's message, answered on `reply` as a
    /// `session.send` is. A session that does not run takes nothing: its start already failed
    /// the request.
    async fn say(
        &self,
        session: &str,
        request: Identifier,
        text: String,
        images: Vec<SentImage>,
        reply: Reply,
    ) {
        let Some(session) = messages::identifier(session) else {
            return;
        };
        let arrived = self.go_on_for_owner(&session);
        let command = Command::Send {
            request,
            text,
            images,
            message_id: None,
            arrived,
            pressed_at_ms: now_ms(),
            reply,
        };
        let kept = self.registry().keep_for_next(&session, command);
        if let Some(command) = kept {
            self.send(&session, command).await;
        }
    }

    async fn send(&self, session: &Identifier, command: Command) -> bool {
        let handle = self.registry().sessions.get(session).cloned();
        match handle {
            Some(handle) => handle.send(command).await,
            None => false,
        }
    }
}
