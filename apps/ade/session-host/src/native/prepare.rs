//! Starting a native session: its index opened under the cap on all indexes, rebuilt from the
//! provider's transcript when needed, and its provider process spawned, before its actor runs.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use lervo_session_core::ports::{ConversationMode, Launch, SentImage, StreamDecoder};
use lervo_session_core::retention::INDEX_CAP_BYTES;
use lervo_session_core::transcript::Transcript;
use lervo_session_protocol::Identifier;
use lervo_session_store::{StoreError, retention};
use lervo_session_stream::family::Inputs;
use lervo_session_stream::{StreamCommand, StreamError, StreamProcess};
use tokio::sync::{mpsc, watch};

use super::{
    Ask, Brake, ExitReport, FirstInput, FirstTurn, Known, Native, Outage, Renewing, Standing,
};
use crate::diagnostics::{Diagnostics, Field};
use crate::index::Index;
use crate::index_damage;
use crate::rooms::Room;
use crate::session::{Command, Fanout, SessionHandle, StatusSink, Unheard};
use crate::transcript_read::Read;
use crate::{carried, rebuild};

/// Bytes of sealed segments one session keeps in memory.
const SEGMENT_CACHE_BYTES: usize = 1024 * 1024;
/// Why a native session did not start.
#[derive(Debug, thiserror::Error)]
pub(crate) enum StartError {
    #[error(transparent)]
    Process(#[from] StreamError),
    #[error(transparent)]
    Index(#[from] StoreError),
    #[error("conversation_index_unavailable: {0}")]
    IndexDirectory(#[from] std::io::Error),
}

/// Where a native session keeps its index.
pub(crate) struct IndexPlace {
    /// The directory of all conversation indexes.
    pub(crate) root: PathBuf,
    /// Sessions whose indexes are in use and must survive the cap.
    pub(crate) in_use: Vec<String>,
    /// Where an index the cap removed or could not, and a carry that was dropped, are recorded.
    pub(crate) diagnostics: Diagnostics,
}

/// A native session whose index is open and whose provider process runs, before its actor does.
pub(crate) struct Prepared<D> {
    pub(super) session: Identifier,
    pub(super) channel: u32,
    pub(super) initial_input: Option<String>,
    pub(super) initial_images: Vec<SentImage>,
    pub(super) directory: PathBuf,
    pub(super) stored: u64,
    pub(super) index: Index,
    pub(super) process: StreamProcess,
    pub(super) decoder: D,
    pub(super) diagnostics: Diagnostics,
}

/// Opens the index in `<root>/<session>`, applying the cap on all indexes, and starts `launch`
/// with piped streams. This is blocking file and process work: the lifecycle runs it off the
/// async workers and outside the registry's lock.
///
/// With the provider's `transcript`, whole or after the index's mark (ADR-0824), the index is
/// rebuilt from it first when it holds a different number of items, so turns from the CLI
/// conversation appear here too. Items carried from a session this one continues (ADR-0821) stay.
pub(crate) fn prepare<D: StreamDecoder>(
    launch: &Launch,
    session: Identifier,
    channel: u32,
    decoder: D,
    indexes: &IndexPlace,
    transcript: Option<Read>,
) -> Result<Prepared<D>, StartError> {
    let directory: PathBuf = indexes.root.join(session.as_str());
    retention::touch(&directory)?;
    let mut keep: Vec<&str> = indexes.in_use.iter().map(String::as_str).collect();
    keep.push(session.as_str());
    let capped = carried::enforce_cap(&indexes.root, INDEX_CAP_BYTES, &keep)?;
    for (event, sessions, reason) in [
        (
            "session.index_removed",
            &capped.indexes.removed,
            "index_cap",
        ),
        ("session.carry_dropped", &capped.carries, "waiting_bound"),
    ] {
        for of in sessions {
            let fields = [
                ("session", Field::Code(of)),
                ("reason", Field::Code(reason)),
            ];
            indexes.diagnostics.record(event, &fields);
        }
    }
    for (of, error) in &capped.indexes.failed {
        let reason = format!("{:?}", error.kind());
        let fields = [
            ("session", Field::Code(of)),
            ("reason", Field::Code(&reason)),
        ];
        indexes
            .diagnostics
            .record("session.index_remove_failed", &fields);
    }
    let (index, stored) = open_index(&directory, &session, indexes, transcript)?;
    let process = StreamProcess::spawn(&StreamCommand {
        run: run_of(&session),
        program: launch.program.clone(),
        arguments: launch.arguments.clone(),
        environment: launch.environment.clone(),
        environment_remove: launch.environment_remove.clone(),
        working_directory: launch.working_directory.clone(),
    })?;
    Ok(Prepared {
        session,
        channel,
        initial_input: launch.initial_input.clone(),
        initial_images: launch.initial_images.clone(),
        directory,
        stored,
        index,
        process,
        decoder,
        diagnostics: indexes.diagnostics.clone(),
    })
}

/// Opens the session's index in `directory`, rebuilt from `transcript` where that is ahead, and
/// says how many items it holds.
pub(super) fn open_index(
    directory: &Path,
    session: &Identifier,
    indexes: &IndexPlace,
    transcript: Option<Read>,
) -> Result<(Index, u64), StartError> {
    let opened = rebuild::open_synced(directory, SEGMENT_CACHE_BYTES, transcript)?;
    if let Some(reason) = opened.mark_dropped {
        let fields = [
            ("session", Field::Code(session.as_str())),
            ("reason", Field::Code(reason)),
        ];
        indexes
            .diagnostics
            .record("session.transcript_mark_dropped", &fields);
    }
    let store = opened.store;
    let stored = store.len();
    let (damaged, found_in, diagnostics) = (
        directory.to_path_buf(),
        session.as_str().to_owned(),
        indexes.diagnostics.clone(),
    );
    let index = Index::spawn(
        store,
        Box::new(move || index_damage::found(&damaged, &found_in, &diagnostics)),
    )?;
    Ok((index, stored))
}

/// The name of one run of the session's provider, which no other run of it has.
fn run_of(session: &Identifier) -> String {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    let started = since.map_or(0, |since| since.as_nanos());
    format!("{}:{started}", session.as_str())
}

impl<D: StreamDecoder> Prepared<D> {
    /// The session's actor, which has yet to run. `first_input` says who its first instruction is
    /// from.
    pub(crate) fn start(
        self,
        around: Surroundings,
        on_exit: ExitReport,
        first_input: FirstInput,
    ) -> Unheard {
        let started = self.actor(around, on_exit, first_input);
        Unheard::new(
            started.handle,
            started.actor.run(started.process, started.commands),
        )
    }

    /// The session's actor before it runs, with what it runs on.
    pub(super) fn actor(
        self,
        around: Surroundings,
        on_exit: ExitReport,
        first_input: FirstInput,
    ) -> Actor<D> {
        let (handle, commands, ended) = SessionHandle::new(ConversationMode::Native, self.channel);
        let root = self.process.root();
        let handle = handle.with_provider(root.as_ref().map(|root| root.pid));
        let known = Known::new(
            root,
            self.session.clone(),
            self.diagnostics.clone(),
            around.inputs,
        );
        let brake = Brake::new(&self.process, known.clone());
        let (standing, stood) = Standing::new(around.ask);
        let handle = handle.with_brake(brake.clone()).with_standing(stood);
        let actor = Native {
            fanout: Fanout::new(self.session, ended, around.watchers),
            initial_input: self.initial_input,
            initial_images: self.initial_images,
            directory: self.directory,
            diagnostics: self.diagnostics,
            transcript: Transcript::new(self.stored),
            index: self.index,
            decoder: self.decoder,
            on_exit: Some(on_exit),
            room: around.room,
            brake,
            first_input,
            in_turn: false,
            waiting: VecDeque::new(),
            held: VecDeque::new(),
            outage: Outage::default(),
            first_turn: FirstTurn::default(),
            known,
            renewal: Renewing::default(),
            standing,
        };
        Actor {
            actor,
            process: self.process,
            commands,
            handle,
        }
    }
}

/// What of the session host every native session reaches.
#[derive(Clone)]
pub(crate) struct Surroundings {
    /// Where the session reports each status change.
    pub(crate) watchers: StatusSink,
    /// Where the turns its mentions set off go.
    pub(crate) room: Room,
    /// What the session host asks of every session before the next program takes over.
    pub(crate) ask: watch::Receiver<Ask>,
    /// Tells what the processes under its provider read.
    pub(crate) inputs: Inputs,
}

/// A session's actor before it runs.
pub(super) struct Actor<D> {
    pub(super) actor: Native<D>,
    pub(super) process: StreamProcess,
    pub(super) commands: mpsc::Receiver<Command>,
    pub(super) handle: SessionHandle,
}
