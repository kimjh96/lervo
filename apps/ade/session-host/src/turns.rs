//! The turns of this session host: which run now, which it is writing or wrote without the core
//! having heard, and which sessions the owner stopped (core link, "Turns the core starts"). The
//! last two are kept on disk, so a session host that was cut off starts no turn twice and starts
//! nothing for an agent the owner stopped.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use lervo_session_core::ports::ConversationNotice;
use tokio::sync::watch;

mod arrival;
mod kept_notices;
mod ledger;
mod running;
mod stop_marks;

pub(crate) use arrival::Arrival;
use arrival::Arrivals;
use ledger::Ledger;
pub(crate) use ledger::{Entry, MessageOutcome, Phase};
use running::Reach;
use stop_marks::StopMarks;

/// What the owner's words did to their session's stop when they arrived (`Turns::go_on`).
pub(crate) struct Wrote {
    /// Whether they lifted a stop.
    pub(crate) lifted: bool,
    /// What they keep for `Turns::stopped_since`.
    pub(crate) arrived: u64,
}

/// One per session host, shared by its native sessions and its delivery worker.
pub(crate) struct Turns {
    path: PathBuf,
    /// The sessions whose turn runs, which of all turns of this host it is, and how far it reached
    /// the provider: one that waits for the core counts as running for the core's sake.
    running: watch::Sender<BTreeMap<String, (u64, Reach)>>,
    started: AtomicU64,
    /// Counts each change of how far a turn or message came.
    changed: watch::Sender<u64>,
    ledger: Mutex<Ledger>,
    /// The owner's messages that arrived and have no answer yet.
    arrivals: Mutex<Arrivals>,
    /// Which stops came after a message arrived, which the stop the ledger keeps stops telling once
    /// the owner's next words lift it.
    stops: Mutex<StopMarks>,
    /// One save at a time, so an older state never replaces a newer one.
    saving: tokio::sync::Mutex<()>,
}

impl Turns {
    /// Reads what an earlier session host left at `path`. An unreadable file is moved aside and
    /// named as the second value: what it knew is lost, so its turns may start again.
    pub(crate) fn open(path: PathBuf) -> (Self, bool) {
        let (ledger, unreadable) = ledger::read(&path);
        let turns = Self {
            path,
            running: watch::Sender::default(),
            started: AtomicU64::new(0),
            changed: watch::Sender::new(0),
            ledger: Mutex::new(ledger),
            arrivals: Mutex::default(),
            stops: Mutex::default(),
            saving: tokio::sync::Mutex::new(()),
        };
        (turns, unreadable)
    }

    /// Saves how far the turn or message came for `session`. False when it could not be saved:
    /// one that is asked for or written next may then not be. A save that fails later leaves the
    /// phase before it on disk.
    pub(crate) async fn reached(self: &Arc<Self>, id: &str, session: &str, phase: Phase) -> bool {
        lock(&self.ledger).put(id, session, phase);
        self.changed.send_modify(|count| *count += 1);
        self.save().await
    }

    /// Counts a message of the owner's as on its way until what this gives is dropped.
    pub(crate) fn arrives(self: &Arc<Self>, id: &str) -> Arrival {
        Arrival::new(self, id.to_owned())
    }

    /// What became of a message of the owner's, once this session host answered it.
    pub(crate) async fn message_outcome(&self, id: &str) -> MessageOutcome {
        let mut changed = self.changed.subscribe();
        loop {
            // Asked first: a message's outcome is kept before it stops counting as on its way.
            let arrived = lock(&self.arrivals).holds(id);
            let outcome = if arrived {
                MessageOutcome::Pending
            } else {
                lock(&self.ledger).message_outcome(id)
            };
            if outcome != MessageOutcome::Pending {
                return outcome;
            }
            // The sender lives as long as this.
            if changed.changed().await.is_err() {
                return outcome;
            }
        }
    }

    /// Forgets the turn or message: the core heard what became of it, or it reached no provider.
    pub(crate) async fn settle(self: &Arc<Self>, id: &str) {
        if lock(&self.ledger).settle(id) {
            self.save().await;
        }
    }

    /// The turns the core may not have heard about: those written, and those an earlier session
    /// host was cut off in.
    pub(crate) fn unheard(&self) -> Vec<Entry> {
        lock(&self.ledger).unheard()
    }

    /// The owner stopped the session, which holds from now on. False when it did before. It is
    /// saved with `save`, so nothing the stop must reach waits for the disk.
    pub(crate) fn stop(&self, session: &str) -> bool {
        let mut ledger = lock(&self.ledger);
        lock(&self.stops).stopped(session);
        ledger.stop(session, true)
    }

    /// The owner wrote there again, which holds from now on. The lift is saved with `save`.
    pub(crate) fn go_on(&self, session: &str) -> Wrote {
        let mut ledger = lock(&self.ledger);
        // Under the ledger's lock, as `stop` numbers a stop, so no stop comes between the words'
        // mark and the lift: one before them is theirs to lift, and one after holds for them.
        let arrived = lock(&self.stops).mark();
        Wrote {
            lifted: ledger.stop(session, false),
            arrived,
        }
    }

    /// What the owner's message keeps when it arrives, for `stopped_since`.
    pub(crate) fn arrived(&self) -> u64 {
        lock(&self.stops).mark()
    }

    /// Whether the owner stopped the session since a message that kept `arrived` arrived, also when
    /// words that came after it lifted that stop, or whether the session is stopped now.
    pub(crate) fn stopped_since(&self, session: &str, arrived: u64) -> bool {
        let ledger = lock(&self.ledger);
        ledger.is_stopped(session) || lock(&self.stops).stopped_after(session, arrived)
    }

    /// Saves that the core saved the stop of the session.
    pub(crate) async fn stop_saved(self: &Arc<Self>, session: &str) {
        if lock(&self.ledger).stop_saved(session) {
            self.save().await;
        }
    }

    /// The stopped sessions whose stop the core did not save yet.
    pub(crate) fn unsaved_stops(&self) -> Vec<String> {
        lock(&self.ledger).unsaved_stops()
    }

    /// Keeps a line for a conversation that does not run.
    pub(crate) async fn keep_notice(self: &Arc<Self>, notice: ConversationNotice) {
        lock(&self.ledger).keep_notice(notice);
        self.save().await;
    }

    /// The lines kept for a conversation, oldest first.
    pub(crate) fn kept_notices(&self, session: &str) -> Vec<ConversationNotice> {
        lock(&self.ledger).kept_notices(session)
    }

    /// Forgets the lines of a conversation that shows them now.
    pub(crate) async fn notices_shown(self: &Arc<Self>, session: &str) {
        if lock(&self.ledger).notices_shown(session) {
            self.save().await;
        }
    }

    pub(crate) fn is_stopped(&self, session: &str) -> bool {
        lock(&self.ledger).is_stopped(session)
    }

    /// Saves everything, trying twice. False when neither worked.
    pub(crate) async fn save(self: &Arc<Self>) -> bool {
        let _one = self.saving.lock().await;
        let text = lock(&self.ledger).text();
        let path = self.path.clone();
        let write = move || (0..2).any(|_| ledger::write(&path, &text).is_ok());
        tokio::task::spawn_blocking(write).await.unwrap_or(false)
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    // A failing setup step should stop the test at once, so this test module may unwrap.
    #![allow(clippy::unwrap_used)]

    use std::sync::Arc;

    use super::{MessageOutcome, Phase, Turns};

    fn open(directory: &tempfile::TempDir) -> Arc<Turns> {
        let (turns, unreadable) = Turns::open(directory.path().join("turns.json"));
        assert!(!unreadable);
        Arc::new(turns)
    }

    #[tokio::test]
    async fn tells_a_written_turn_from_one_it_was_cut_off_in_after_a_restart() {
        let directory = tempfile::tempdir().unwrap();
        let before = open(&directory);
        assert!(before.reached("wrk_1", "ses_a", Phase::Asking).await);
        assert!(before.reached("wrk_1", "ses_a", Phase::Writing).await);
        assert!(before.reached("wrk_1", "ses_a", Phase::Written).await);
        assert!(before.reached("wrk_2", "ses_b", Phase::Writing).await);
        assert!(before.reached("wrk_3", "ses_c", Phase::Writing).await);
        before.settle("wrk_3").await;
        // Still asked of the core, so it reached no provider and may start again.
        assert!(before.reached("wrk_4", "ses_d", Phase::Asking).await);
        assert!(before.reached("msg_1", "ses_a", Phase::Returned).await);
        // This session host still writes the second, so it is not unheard of yet.
        let seen = |turns: &Turns| {
            let unheard = turns.unheard().into_iter();
            let seen = unheard.map(|entry| (entry.id, entry.session, entry.phase));
            seen.collect::<Vec<_>>()
        };
        let of = |id: &str, session: &str, phase| (id.to_owned(), session.to_owned(), phase);
        let written = of("wrk_1", "ses_a", Phase::Written);
        let returned = of("msg_1", "ses_a", Phase::Returned);
        assert_eq!(seen(&before), [written.clone(), returned.clone()]);

        let after = open(&directory);
        let cut_off = of("wrk_2", "ses_b", Phase::CutOff);
        assert_eq!(seen(&after), [written, cut_off, returned]);
        for id in ["wrk_1", "wrk_2", "msg_1"] {
            after.settle(id).await;
        }
        assert!(open(&directory).unheard().is_empty());
    }

    #[tokio::test]
    async fn keeps_the_owners_stop_over_a_restart_until_the_owner_writes() {
        let directory = tempfile::tempdir().unwrap();
        let before = open(&directory);
        assert!(before.stop("ses_a"));
        assert!(!before.stop("ses_a"), "it was stopped before");
        assert!(before.is_stopped("ses_a"), "before anything is saved");
        assert!(before.save().await);
        let after = open(&directory);
        assert!(after.is_stopped("ses_a"));
        assert!(!after.is_stopped("ses_b"));
        // The core did not save it yet. Once it did, the stop still holds.
        assert_eq!(after.unsaved_stops(), ["ses_a"]);
        after.stop_saved("ses_a").await;
        let after = open(&directory);
        assert_eq!(after.unsaved_stops(), Vec::<String>::new());
        assert!(after.is_stopped("ses_a"));
        assert!(after.go_on("ses_a").lifted);
        assert!(!after.go_on("ses_a").lifted, "it was not stopped");
        assert!(after.save().await);
        assert!(!open(&directory).is_stopped("ses_a"));
    }

    #[test]
    fn keeps_a_stop_for_the_message_before_it_when_later_words_lift_it() {
        let directory = tempfile::tempdir().unwrap();
        let turns = open(&directory);
        let waiting = turns.arrived();
        assert!(turns.stop("ses_a"));
        let next = turns.go_on("ses_a");
        assert!(next.lifted);
        assert!(!turns.is_stopped("ses_a"));
        assert!(turns.stopped_since("ses_a", waiting));
        assert!(
            !turns.stopped_since("ses_a", next.arrived),
            "the words lifted it"
        );
        assert!(!turns.stopped_since("ses_b", waiting));
        assert!(turns.stop("ses_a"));
        assert!(
            turns.stopped_since("ses_a", next.arrived),
            "it came after the words"
        );
        // The stop right after the words holds for them once later words lifted it, too.
        let later = turns.go_on("ses_a");
        assert!(later.lifted);
        assert!(turns.stopped_since("ses_a", next.arrived));
        assert!(!turns.stopped_since("ses_a", later.arrived));
    }

    #[tokio::test]
    async fn tells_after_a_restart_what_became_of_each_message() {
        let directory = tempfile::tempdir().unwrap();
        let before = open(&directory);
        for (id, phase) in [
            ("msg_a", Phase::Written),
            ("msg_b", Phase::Returned),
            ("msg_c", Phase::Writing),
        ] {
            assert!(before.reached(id, "ses_a", phase).await);
        }
        // The core heard of the first two; what became of them is kept all the same.
        before.settle("msg_a").await;
        before.settle("msg_b").await;
        let after = open(&directory);
        let outcomes = [
            after.message_outcome("msg_a").await,
            after.message_outcome("msg_b").await,
            after.message_outcome("msg_c").await,
            after.message_outcome("msg_d").await,
        ];
        assert_eq!(
            outcomes,
            [
                MessageOutcome::Written,
                MessageOutcome::Returned,
                MessageOutcome::Unknown,
                MessageOutcome::Absent
            ]
        );
    }

    #[tokio::test]
    async fn says_that_it_cannot_save_a_turn() {
        let directory = tempfile::tempdir().unwrap();
        let (turns, _) = Turns::open(directory.path().join("missing").join("turns.json"));
        let turns = Arc::new(turns);
        assert!(!turns.reached("wrk_1", "ses_a", Phase::Asking).await);
        assert!(turns.unheard().is_empty());
    }

    #[tokio::test]
    async fn moves_an_unreadable_file_aside() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("turns.json");
        std::fs::write(&path, "{half").unwrap();
        let (turns, unreadable) = Turns::open(path.clone());
        assert!(unreadable);
        assert!(turns.unheard().is_empty());
        let aside = path.with_extension("unreadable");
        assert_eq!(std::fs::read_to_string(aside).unwrap(), "{half");
    }
}
