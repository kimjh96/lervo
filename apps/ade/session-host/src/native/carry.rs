//! A native session as one program of the session host leaves it and the next takes it up. The
//! provider keeps running between the two. What only shows how the session does, such as its
//! sequence and its subscribers, starts anew, as it does for a client that connects again.

use std::collections::VecDeque;
use std::pin::Pin;

use lervo_session_core::ports::{CarriedDecoder, Core, StreamDecoder};
use lervo_session_core::signals::BackgroundTask;
use lervo_session_core::status::SessionEvent;
use lervo_session_protocol::Identifier;
use lervo_session_stream::family::CarriedFamily;
use lervo_session_stream::{HandedProcess, StreamProcess};
use serde::{Deserialize, Serialize};

use super::first_turn::FirstTurn;
use super::prepare::{Prepared, open_index};
use super::{ExitReport, FirstInput, IndexPlace, Native, StartError, Surroundings};
use crate::session::{Delivery, SessionHandle};

/// What the next program needs to go on with a session.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CarriedNative {
    pub(crate) session: String,
    process: HandedProcess,
    decoder: CarriedDecoder,
    pub(crate) in_turn: bool,
    /// Delivered turns waiting for the running turn, oldest first.
    waiting: VecDeque<(String, String)>,
    first_turn: FirstTurn,
    background: Option<CarriedBackground>,
    /// What the provider started, as the looks of a program from before 2026-12-27 found it, with
    /// start times in the host's zone. This program leaves none: such a program would take a start
    /// in UTC for that of another process, and so a command that runs for one that ended.
    family: Option<CarriedFamily>,
    /// What the provider started, as the looks found it, with start times in UTC.
    family_in_utc: Option<CarriedFamily>,
}

/// The work the provider last said it runs in the background.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct CarriedBackground {
    tasks: Vec<BackgroundTask>,
    unconfirmed: bool,
}

/// Why a session could not be taken up. Its provider ends then.
#[derive(Debug, thiserror::Error)]
pub(crate) enum AdoptError {
    #[error("session_name_invalid")]
    Session,
    #[error("decoder_not_carried")]
    Decoder,
    #[error("session_not_prepared")]
    Start(#[from] StartError),
}

impl<D: StreamDecoder> Native<D> {
    /// The session for the next program, whose provider it now inherits; none when its provider
    /// or its decoder cannot be handed over.
    pub(super) async fn carry(&mut self, process: &StreamProcess) -> Option<CarriedNative> {
        let decoder = self.decoder.carry().ok()?;
        Some(CarriedNative {
            session: self.fanout.session().as_str().to_owned(),
            process: process.hand().await.ok()?,
            decoder,
            in_turn: self.in_turn,
            waiting: self
                .waiting
                .iter()
                .map(|turn| (turn.delivery_id.clone(), turn.text.clone()))
                .collect(),
            first_turn: self.first_turn.clone(),
            background: self
                .fanout
                .background()
                .map(|(tasks, unconfirmed)| CarriedBackground { tasks, unconfirmed }),
            family: None,
            family_in_utc: self.known.carry().await,
        })
    }

    /// Puts back what the last program knew, and shows where the session is.
    fn resume(&mut self, carried: Resumed) {
        // The stops are numbered anew here, and one that holds still does.
        let arrived = self.room.turns.arrived();
        let waiting = carried.waiting.into_iter();
        self.waiting = waiting
            .map(|(delivery_id, text)| Delivery {
                delivery_id,
                text,
                arrived,
            })
            .collect();
        self.first_turn = carried.first_turn;
        self.known.resume(carried.family_in_utc, carried.family);
        self.fanout.change(SessionEvent::Launched);
        if carried.in_turn {
            self.set_turn(true);
            self.fanout.change(SessionEvent::TurnStarted);
        }
        if let Some(CarriedBackground { tasks, unconfirmed }) = carried.background {
            self.known.background_changed();
            self.fanout.signal(|signals| signals.background(tasks));
            if unconfirmed {
                self.fanout.signal(|signals| signals.reopened(true));
            }
        }
    }
}

/// What the actor itself takes from the last program.
struct Resumed {
    in_turn: bool,
    waiting: VecDeque<(String, String)>,
    first_turn: FirstTurn,
    background: Option<CarriedBackground>,
    family: Option<CarriedFamily>,
    family_in_utc: Option<CarriedFamily>,
}

/// A session taken up that does nothing yet: it reads nothing its provider wrote, and asks and
/// tells the core nothing.
pub(crate) struct Adopted {
    pub(crate) handle: SessionHandle,
    follow: Pin<Box<dyn Future<Output = ()> + Send>>,
}

impl Adopted {
    /// Lets the session go on.
    pub(crate) fn go_on(self) {
        tokio::spawn(self.follow);
    }
}

/// Takes up a session on `channel`. Blocking while its index opens.
pub(crate) fn adopt<C: Core>(
    core: &C,
    carried: CarriedNative,
    channel: u32,
    indexes: &IndexPlace,
    around: Surroundings,
    on_exit: ExitReport,
) -> Result<Adopted, AdoptError> {
    // First, so that a provider whose session cannot go on ends instead of running unseen.
    let process = StreamProcess::adopt(carried.process).map_err(StartError::from)?;
    let session =
        Identifier::try_from(carried.session.as_str()).map_err(|_| AdoptError::Session)?;
    let decoder = core
        .carried_decoder(carried.decoder)
        .ok_or(AdoptError::Decoder)?;
    let directory = indexes.root.join(session.as_str());
    let (index, stored) = open_index(&directory, &session, indexes, None)?;
    let prepared = Prepared {
        session,
        channel,
        initial_input: None,
        initial_images: Vec::new(),
        directory,
        stored,
        index,
        process,
        decoder,
        diagnostics: indexes.diagnostics.clone(),
    };
    let mut started = prepared.actor(around, on_exit, FirstInput::Other);
    started.actor.resume(Resumed {
        in_turn: carried.in_turn,
        waiting: carried.waiting,
        first_turn: carried.first_turn,
        background: carried.background,
        family: carried.family,
        family_in_utc: carried.family_in_utc,
    });
    Ok(Adopted {
        handle: started.handle,
        follow: Box::pin(started.actor.follow(started.process, started.commands)),
    })
}
