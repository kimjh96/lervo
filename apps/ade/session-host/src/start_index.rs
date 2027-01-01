//! What a start does to the conversation index before the session runs: it carries the lane's
//! index from the session this one continues (ADR-0821), and reads the provider transcript a
//! native index is rebuilt from.

use std::sync::Arc;

use lervo_session_core::ports::Core;
use lervo_session_protocol::Identifier;

use crate::diagnostics::Field;
use crate::host::Host;
use crate::transcript_read::{self, Read};
use crate::{carried, messages, rebuild, transcript_mark};
/// Carrying reads each segment once, so it keeps none in memory.
const NO_CACHE: usize = 0;

impl<C: Core> Host<C> {
    /// Carries the index of the session `session` continues to it before either mode starts, so
    /// the lane's conversation follows it (ADR-0821). `continues` is that session, which the
    /// session host keeps until the carry is done, so every later start of the session carries
    /// it. The earlier index is first brought up to that session's
    /// own transcript, which holds the turns of its CLI conversation the index never did. Nothing
    /// is carried while the earlier session still runs here; a failure is recorded and does not
    /// stop the start. Either way, the next start of the session carries it.
    ///
    /// A carry the session before never finished comes first, since that session rotated to this
    /// one and never starts again. When its earlier session left no index to carry, nothing can
    /// carry it later, so it is recorded as `earlier_index_missing` and dropped.
    pub(crate) async fn carry(&self, session: &Identifier, workspace: &str, continues: String) {
        let Some(links) = self.chain(session, continues).await else {
            return;
        };
        let last = links.len().saturating_sub(1);
        for (at, (later, earlier)) in links.into_iter().enumerate() {
            match self.carry_link(&later, workspace, earlier).await {
                Some(true) => {}
                Some(false) if at < last => {
                    self.carry_failed(&later, "earlier_index_missing");
                    if !self.forget(&later).await {
                        return;
                    }
                }
                _ => return,
            }
        }
    }

    /// The carries this start makes, oldest first, or `None`, recorded, when one cannot be made
    /// now: a record that names no session, or an earlier session that still runs here.
    async fn chain(
        &self,
        session: &Identifier,
        continues: String,
    ) -> Option<Vec<(Identifier, String)>> {
        let (root, own) = (self.indexes.clone(), session.as_str().to_owned());
        let links = match tokio::task::spawn_blocking(move || {
            carried::chain(&root, &own, &continues)
        })
        .await
        {
            Ok(Ok(links)) => links,
            Ok(Err(error)) => {
                self.carry_failed(session, &error.to_string());
                return None;
            }
            Err(_) => {
                self.carry_failed(session, "task_failed");
                return None;
            }
        };
        let mut chain = Vec::with_capacity(links.len());
        for (later, earlier) in links {
            let (Some(later), Some(running)) =
                (messages::identifier(&later), messages::identifier(&earlier))
            else {
                self.carry_failed(session, "continues_invalid");
                return None;
            };
            if self.runs(&running) {
                let fields = [("session", Field::Code(later.as_str()))];
                self.diagnostics.record("session.carry_deferred", &fields);
                return None;
            }
            chain.push((later, earlier));
        }
        Some(chain)
    }

    /// Carries the index of `continues` to `session`'s: `Some(true)` once it is carried,
    /// `Some(false)` when there is no earlier index to carry, and `None`, recorded, when it failed.
    async fn carry_link(
        &self,
        session: &Identifier,
        workspace: &str,
        continues: String,
    ) -> Option<bool> {
        let (root, own) = (self.indexes.clone(), session.as_str().to_owned());
        let (pending_root, pending_own, pending_from) =
            (root.clone(), own.clone(), continues.clone());
        let indexes = Arc::clone(&self.carried);
        let pending = tokio::task::spawn_blocking(move || {
            let _held = indexes.hold();
            carried::pending(&pending_root, &pending_own, &pending_from)
        })
        .await;
        let pending = match pending {
            Ok(Ok(pending)) => pending,
            Ok(Err(error)) => {
                self.carry_failed(session, &error.to_string());
                return None;
            }
            Err(_) => {
                self.carry_failed(session, "task_failed");
                return None;
            }
        };
        let transcript = if pending {
            self.earlier_transcript(session, workspace, &continues)
                .await
        } else {
            None
        };
        let earlier_session = continues.clone();
        let indexes = Arc::clone(&self.carried);
        let carrying = tokio::task::spawn_blocking(move || {
            let _held = indexes.hold();
            let earlier = root.join(&continues);
            // A session whose index was never written, such as one that ran only in the CLI
            // conversation, gets one from its transcript here.
            let mut mark_dropped = None;
            if transcript.is_some() || (pending && earlier.is_dir()) {
                mark_dropped = rebuild::open_synced(&earlier, NO_CACHE, transcript)?.mark_dropped;
            }
            carried::carry(&root, &own, &continues).map(|carried| (carried, mark_dropped))
        })
        .await;
        match carrying {
            Ok(Ok((carried, mark_dropped))) => {
                if let Some(reason) = mark_dropped {
                    self.mark_dropped(&earlier_session, reason);
                }
                if carried && pending {
                    self.carried.changed();
                }
                Some(carried)
            }
            Ok(Err(error)) => {
                self.carry_failed(session, &error.to_string());
                None
            }
            Err(_) => {
                self.carry_failed(session, "task_failed");
                None
            }
        }
    }

    /// Drops the record that `session` has a carry to make, or records why it could not.
    async fn forget(&self, session: &Identifier) -> bool {
        let (root, own) = (self.indexes.clone(), session.as_str().to_owned());
        match tokio::task::spawn_blocking(move || carried::forget(&root, &own)).await {
            Ok(Ok(())) => true,
            Ok(Err(error)) => {
                self.carry_failed(session, &error.to_string());
                false
            }
            Err(_) => {
                self.carry_failed(session, "task_failed");
                false
            }
        }
    }

    /// Whether this session host runs a process of `session`.
    pub(crate) fn runs(&self, session: &Identifier) -> bool {
        self.registry()
            .sessions
            .get(session)
            .is_some_and(|handle| handle.is_running())
    }

    /// The session `session` has yet to carry, kept from the launch that named it: `named`, or
    /// what an earlier launch named, one that was refused included.
    pub(crate) async fn continues(
        &self,
        session: &Identifier,
        named: Option<String>,
    ) -> Option<String> {
        if named
            .as_deref()
            .is_some_and(|named| messages::identifier(named).is_none())
        {
            self.carry_failed(session, "continues_invalid");
            return None;
        }
        let (root, own) = (self.indexes.clone(), session.as_str().to_owned());
        let resolved =
            tokio::task::spawn_blocking(move || carried::resolve(&root, &own, named.as_deref()))
                .await;
        let continues = match resolved {
            Ok(Ok(continues)) => continues?,
            Ok(Err(error)) => {
                self.carry_failed(session, &error.to_string());
                return None;
            }
            Err(_) => {
                self.carry_failed(session, "task_failed");
                return None;
            }
        };
        Some(continues)
    }

    /// The whole transcript of the earlier session, or `None`, recorded, when it cannot be read;
    /// the earlier index is then carried as it is. The carry makes the earlier index this
    /// session's carried items, which no open of this session reads again, so it is read whole
    /// here and never after its mark: a segment damaged before the mark is rebuilt before it
    /// moves. That costs one whole read of the earlier session's transcript per carry.
    async fn earlier_transcript(
        &self,
        session: &Identifier,
        workspace: &str,
        continues: &str,
    ) -> Option<Read> {
        match transcript_read::read(&*self.core, workspace, Some(continues), None).await {
            Ok(transcript) => Some(transcript),
            Err(reason) => {
                self.unread("session.carry_unsynced", session.as_str(), reason);
                None
            }
        }
    }

    fn carry_failed(&self, session: &Identifier, failure: &str) {
        // An index error's text starts with its code.
        let code = failure.split(':').next().unwrap_or_default();
        let fields = [
            ("session", Field::Code(session.as_str())),
            ("reason", Field::Code(code)),
        ];
        self.diagnostics.record("session.carry_failed", &fields);
    }

    /// The provider transcript of the workspace's session for the index of `session`: after the
    /// index's mark when it has one (ADR-0824), or `None`, recorded, when it cannot be read; the
    /// index then stays as it is.
    pub(crate) async fn read_transcript(&self, workspace: &str, session: &str) -> Option<Read> {
        let directory = self.indexes.join(session);
        let readable = move || transcript_mark::read_or_remove(&directory);
        let resume = match tokio::task::spawn_blocking(readable).await {
            Ok(Ok(resume)) => resume,
            Ok(Err(_)) | Err(_) => {
                self.mark_dropped(session, "mark_unreadable");
                None
            }
        };
        match transcript_read::read(&*self.core, workspace, None, resume.as_ref()).await {
            Ok(transcript) => Some(transcript),
            Err(reason) => {
                self.unread("session.transcript_unread", session, reason);
                None
            }
        }
    }

    /// Notes beside the index of `session` that it now runs in a terminal, so the index's saved
    /// rows do not show as all that was said (`stored_range`). One that cannot be noted is recorded.
    pub(crate) async fn note_terminal(&self, session: &Identifier) {
        let directory = self.indexes.join(session.as_str());
        let note = move || transcript_mark::note_terminal(&directory);
        if !matches!(tokio::task::spawn_blocking(note).await, Ok(Ok(()))) {
            let fields = [("session", Field::Code(session.as_str()))];
            self.diagnostics.record("session.terminal_unnoted", &fields);
        }
    }

    /// Records why the transcript an index would have followed could not be read.
    fn unread(&self, event: &'static str, session: &str, reason: &str) {
        let fields = [
            ("session", Field::Code(session)),
            ("reason", Field::Code(reason)),
        ];
        self.diagnostics.record(event, &fields);
    }

    /// Records that the index of `index` dropped its transcript mark, so its next open reads the
    /// transcript whole.
    pub(crate) fn mark_dropped(&self, index: &str, reason: &str) {
        let fields = [
            ("session", Field::Code(index)),
            ("reason", Field::Code(reason)),
        ];
        self.diagnostics
            .record("session.transcript_mark_dropped", &fields);
    }
}
