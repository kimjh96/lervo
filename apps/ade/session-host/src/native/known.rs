//! What a native session's provider started, kept known while the provider runs, and what its
//! finished commands left ended with them (core link, "Turns the core starts"). A process that
//! leads a group of its own loses every tie to a provider that ended by itself, and only an
//! earlier look still knows it then. Looks run off the async workers, one row at a time.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use lervo_session_core::content::ToolStatus;
use lervo_session_core::transcript::{Content, Input};
use lervo_session_protocol::Identifier;
use lervo_session_stream::family::{CarriedFamily, Ended, Family, Inputs, Left, Root, Waits, Why};

use crate::diagnostics::{Diagnostics, Field};

/// How long after a command's end the first look waits, so commands that end together share one
/// and what a shell ends by itself is gone.
const SETTLE: Duration = Duration::from_millis(500);
/// How long a row of looks waits between two of them.
const BETWEEN_LOOKS: Duration = Duration::from_millis(250);
/// How long a provider says nothing before what runs then is noted: a command may run, and what
/// else the provider keeps running would hide whose its leftovers are.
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
    /// Tells the looks what processes read.
    inputs: Inputs,
    /// Held while the processes are looked at, so only blocking work takes it.
    state: Arc<Mutex<State>>,
    /// How many ends of the provider wait for `state`. No look goes before them.
    ends: Arc<AtomicUsize>,
    /// A command ended, and no look started since.
    due: Arc<AtomicBool>,
    /// A row of looks runs.
    looking: Arc<AtomicBool>,
    /// The provider said something since the quiet was last waited for.
    said: Arc<AtomicBool>,
    /// The quiet is waited for.
    listening: Arc<AtomicBool>,
}

impl Known {
    pub(super) fn new(
        root: Option<Root>,
        session: Identifier,
        diagnostics: Diagnostics,
        inputs: Inputs,
    ) -> Self {
        Self {
            root,
            session,
            diagnostics,
            inputs,
            ends: Arc::default(),
            state: Arc::default(),
            due: Arc::default(),
            looking: Arc::default(),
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

    /// The provider said something: once it is quiet, a command may run. This waits for no word of
    /// background work, because a provider also keeps helpers running that it never tells of.
    pub(super) fn said(&self) {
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
            if let Some(mut state) = self.state_to_look() {
                let family = state.family.take();
                state.family = Some(Family::during_command(root, family, &self.inputs));
            }
        });
        let _ = noted.await;
    }

    /// The provider's background work changed: a command of it may have ended.
    pub(super) fn background_changed(&self) {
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
        let Some(mut state) = self.state_to_look() else {
            return false;
        };
        let (family, looked) = Family::after_command(root, state.family.take(), &self.inputs);
        state.family = Some(family);
        drop(state);
        let Some((left, again)) = looked else {
            self.record("session.programs_unread", &[]);
            return false;
        };
        self.report(&left);
        again
    }

    /// Records what one look found. The count goes first: it stays right when a full queue drops
    /// some of the programs after it.
    fn report(&self, left: &Left) {
        if !left.ended.is_empty() {
            let count = u64::try_from(left.ended.len()).unwrap_or(u64::MAX);
            self.record("session.programs_ended", &[("count", Field::Number(count))]);
        }
        for (program, why) in &left.ended {
            let (reason, command) = match why {
                Why::Command(command) => ("command_ended", Some(*command)),
                Why::Alone => ("nothing_runs", None),
                Why::Shared => ("shares_session", None),
                Why::Unrecorded => ("unrecorded", None),
            };
            let mut fields = vec![
                ("pid", Field::Number(u64::from(program.pid))),
                ("program", Field::Program(&program.name)),
                ("reason", Field::Code(reason)),
            ];
            fields.extend(command.map(|pid| ("command", Field::Number(u64::from(pid)))));
            self.record("session.program_ended", &fields);
        }
        let outlived = left.outlived.iter();
        let outlived = outlived.map(|one| (one, "hangup_outlived", None));
        let daemons = left.daemons.iter().map(|one| (one, "daemon", None));
        let held = left.held.iter().map(|(one, waits)| {
            let reason = match waits {
                Waits::Starter(_) => "starter_runs",
                Waits::Unseen => "command_unknown",
                Waits::Provider(_) => "provider_unknown",
            };
            (one, reason, waits.on())
        });
        for (program, reason, child) in outlived.chain(daemons).chain(held) {
            let mut fields = vec![
                ("pid", Field::Number(u64::from(program.pid))),
                ("program", Field::Program(&program.name)),
                ("reason", Field::Code(reason)),
            ];
            fields.extend(child.map(|pid| ("command", Field::Number(u64::from(pid)))));
            self.record("session.program_stayed", &fields);
        }
    }

    fn record(&self, event: &str, more: &[(&str, Field<'_>)]) {
        let mut fields = vec![("session", Field::Code(self.session.as_str()))];
        fields.extend_from_slice(more);
        self.diagnostics.record(event, &fields);
    }

    /// What the looks found, for the next program; none before the first look.
    pub(super) async fn carry(&self) -> Option<CarriedFamily> {
        let known = self.clone();
        let carried = tokio::task::spawn_blocking(move || known.state().family.as_ref()?.carry());
        carried.await.ok().flatten()
    }

    /// Goes on from what the last program found, with a look at what changed since. What a program
    /// with start times `in_host_zone` found may tell nothing now; then nothing is known, as before
    /// a first look. Blocking for what such a program found.
    pub(super) fn resume(
        &self,
        carried: Option<CarriedFamily>,
        in_host_zone: Option<CarriedFamily>,
    ) {
        let carried = carried.or_else(|| self.read_anew(in_host_zone?));
        if let (Some(root), Some(carried)) = (&self.root, carried) {
            self.state().family = Some(Family::carried(root, carried));
        }
        self.command_ended();
    }

    fn read_anew(&self, in_host_zone: CarriedFamily) -> Option<CarriedFamily> {
        let read = in_host_zone.from_host_zone(self.root.as_ref()?);
        if read.is_none() {
            self.record("session.programs_unread", &[]);
        }
        read
    }

    /// Asks the provider and what it started to end; nothing is looked at after that. `None`
    /// without a provider. A blocking call.
    pub(super) fn ask(&self) -> Option<Family> {
        let root = self.root.as_ref()?;
        let mut state = self.state_to_end();
        state.over = true;
        Some(Family::ask(root, state.family.take()))
    }

    /// Ends the provider with what it started, at once. `None` without a provider. A blocking
    /// call.
    pub(super) fn end(&self) -> Option<Ended> {
        let root = self.root.as_ref()?;
        let mut state = self.state_to_end();
        let ended = Family::find_after(root, state.family.take()).end(Instant::now());
        state.over |= ended.provider;
        Some(ended)
    }

    /// The state for a look, or `None` when the provider is over or its end waits: a look may take
    /// seconds, and the end finds what runs by itself.
    fn state_to_look(&self) -> Option<MutexGuard<'_, State>> {
        let state = self.state();
        (!state.over && self.ends.load(Ordering::SeqCst) == 0).then_some(state)
    }

    /// The state for the provider's end, which waits for no look but the one under way.
    fn state_to_end(&self) -> MutexGuard<'_, State> {
        self.ends.fetch_add(1, Ordering::SeqCst);
        let state = self.state();
        self.ends.fetch_sub(1, Ordering::SeqCst);
        state
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}
