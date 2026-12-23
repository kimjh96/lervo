//! What a native session's provider started, kept known while the provider runs, and what its
//! finished commands left ended with them (core link, "Turns the core starts"). A process that
//! leads a group of its own loses every tie to a provider that ended by itself, and only an
//! earlier look still knows it then. Looks run off the async workers, one row at a time.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use lervo_session_core::content::ToolStatus;
use lervo_session_core::transcript::{Content, Input};
use lervo_session_protocol::Identifier;
use lervo_session_stream::family::{CarriedFamily, Ended, Family, Left, Root};

use crate::diagnostics::{Diagnostics, Field};

/// How long after a command's end the first look waits, so commands that end together share one
/// and what a shell ends by itself is gone.
const SETTLE: Duration = Duration::from_millis(500);
/// How long a row of looks waits between two of them.
const BETWEEN_LOOKS: Duration = Duration::from_millis(250);
/// How long a provider with background work says nothing before what runs then is noted: a command
/// of its turn may run, and the background work would hide whose its leftovers are.
const QUIET: Duration = Duration::from_millis(500);

#[derive(Default)]
struct State {
    family: Option<Family>,
    /// The provider is ending, or ended: its number may become another process's.
    over: bool,
}

/// What a running provider started, as the last look found it.
#[derive(Clone)]
pub(super) struct Known {
    root: Option<Root>,
    session: Identifier,
    diagnostics: Diagnostics,
    /// Held while the processes are looked at, so only blocking work takes it.
    state: Arc<Mutex<State>>,
    /// A command ended, and no look started since.
    due: Arc<AtomicBool>,
    /// A row of looks runs.
    looking: Arc<AtomicBool>,
    /// The provider holds background work.
    background: Arc<AtomicBool>,
    /// The provider said something since the quiet was last waited for.
    said: Arc<AtomicBool>,
    /// The quiet is waited for.
    listening: Arc<AtomicBool>,
}

impl Known {
    pub(super) fn new(root: Option<Root>, session: Identifier, diagnostics: Diagnostics) -> Self {
        Self {
            root,
            session,
            diagnostics,
            state: Arc::default(),
            due: Arc::default(),
            looking: Arc::default(),
            background: Arc::default(),
            said: Arc::default(),
            listening: Arc::default(),
        }
    }

    /// Hears what the provider says: a tool that finished may have been a command.
    pub(super) fn heard(&self, input: &Input) {
        if let Input::Item { content, .. } = input
            && let Content::ToolActivity { status, .. } = content
            && *status != ToolStatus::Running
        {
            self.command_ended();
        }
    }

    /// The provider said something. Without background work, a command's leftovers are told apart
    /// by its end alone, and nothing is noted.
    pub(super) fn said(&self) {
        if !self.background.load(Ordering::SeqCst) {
            return;
        }
        self.said.store(true, Ordering::SeqCst);
        if !self.listening.swap(true, Ordering::SeqCst) {
            tokio::spawn(self.clone().note_once_quiet());
        }
    }

    /// Notes which command each running program is of, once the provider is quiet.
    async fn note_once_quiet(self) {
        loop {
            while self.said.swap(false, Ordering::SeqCst) {
                tokio::time::sleep(QUIET).await;
            }
            self.listening.store(false, Ordering::SeqCst);
            // What was said before the wait was over left its note to this wait.
            let said = self.said.load(Ordering::SeqCst);
            if !said || self.listening.swap(true, Ordering::SeqCst) {
                break;
            }
        }
        let noted = tokio::task::spawn_blocking(move || {
            let Some(root) = &self.root else {
                return;
            };
            let mut state = self.state();
            if !state.over {
                state.family = Some(Family::during_command(root, state.family.take()));
            }
        });
        let _ = noted.await;
    }

    /// The provider's background work changed: a command of it may have ended. It holds some now,
    /// or none.
    pub(super) fn background_changed(&self, some: bool) {
        self.background.store(some, Ordering::SeqCst);
        self.command_ended();
    }

    /// A command of the provider ended: what it left is told so soon.
    fn command_ended(&self) {
        self.due.store(true, Ordering::SeqCst);
        if !self.looking.swap(true, Ordering::SeqCst) {
            tokio::spawn(self.clone().look_in_a_row());
        }
    }

    /// The provider finished a turn. It may end now, so what it keeps across turns is looked at
    /// at once, before its tie may be lost.
    pub(super) fn turn_ended(&self) {
        let known = self.clone();
        tokio::task::spawn_blocking(move || known.look());
        self.command_ended();
    }

    /// Looks until no told program is waited for and no command ended since the last look.
    async fn look_in_a_row(self) {
        loop {
            tokio::time::sleep(SETTLE).await;
            self.due.store(false, Ordering::SeqCst);
            while self.look_off_workers().await {
                tokio::time::sleep(BETWEEN_LOOKS).await;
                self.due.store(false, Ordering::SeqCst);
            }
            self.looking.store(false, Ordering::SeqCst);
            // A command that ended before the row was over left its look to this row.
            let due = self.due.load(Ordering::SeqCst);
            if !due || self.looking.swap(true, Ordering::SeqCst) {
                return;
            }
        }
    }

    async fn look_off_workers(&self) -> bool {
        let known = self.clone();
        let looked = tokio::task::spawn_blocking(move || known.look()).await;
        looked.unwrap_or(false)
    }

    /// Looks once, and answers whether another look is due. A blocking call.
    fn look(&self) -> bool {
        let Some(root) = &self.root else {
            return false;
        };
        let mut state = self.state();
        if state.over {
            return false;
        }
        let (family, looked) = Family::after_command(root, state.family.take());
        state.family = Some(family);
        drop(state);
        let Some((left, again)) = looked else {
            self.record("session.programs_unread", &[]);
            return false;
        };
        self.report(&left);
        again
    }

    fn report(&self, left: &Left) {
        if left.ended > 0 {
            let count = u64::try_from(left.ended).unwrap_or(u64::MAX);
            self.record("session.programs_ended", &[("count", Field::Number(count))]);
        }
        let outlived = left.outlived.iter().map(|pid| (pid, "hangup_outlived"));
        let daemons = left.daemons.iter().map(|pid| (pid, "daemon"));
        let unsure = left.unsure.iter().map(|pid| (pid, "command_unknown"));
        for (pid, reason) in outlived.chain(daemons).chain(unsure) {
            let fields = [
                ("pid", Field::Number(u64::from(*pid))),
                ("reason", Field::Code(reason)),
            ];
            self.record("session.program_stayed", &fields);
        }
    }

    fn record(&self, event: &str, more: &[(&str, Field<'_>)]) {
        let mut fields = vec![("session", Field::Code(self.session.as_str()))];
        fields.extend(more.iter().map(|(name, field)| {
            let field = match field {
                Field::Number(number) => Field::Number(*number),
                Field::Code(code) => Field::Code(code),
            };
            (*name, field)
        }));
        self.diagnostics.record(event, &fields);
    }

    /// What the looks found, for the next program; none before the first look.
    pub(super) async fn carry(&self) -> Option<CarriedFamily> {
        let known = self.clone();
        let carried = tokio::task::spawn_blocking(move || known.state().family.as_ref()?.carry());
        carried.await.ok().flatten()
    }

    /// Goes on from what the last program found, with a look at what changed since.
    pub(super) fn resume(&self, carried: Option<CarriedFamily>) {
        if let (Some(root), Some(carried)) = (&self.root, carried) {
            self.state().family = Some(Family::carried(root, carried));
        }
        self.command_ended();
    }

    /// Asks the provider and what it started to end; nothing is looked at after that. `None`
    /// without a provider. A blocking call.
    pub(super) fn ask(&self) -> Option<Family> {
        let root = self.root.as_ref()?;
        let mut state = self.state();
        state.over = true;
        Some(Family::ask(root, state.family.take()))
    }

    /// Ends the provider with what it started, at once. `None` without a provider. A blocking
    /// call.
    pub(super) fn end(&self) -> Option<Ended> {
        let root = self.root.as_ref()?;
        let mut state = self.state();
        let ended = Family::find_after(root, state.family.take()).end(Instant::now());
        state.over |= ended.provider;
        Some(ended)
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
