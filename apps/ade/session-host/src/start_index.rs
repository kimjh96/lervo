//! What a start does to the conversation index before the session runs: it carries the lane's
//! index from the session this one continues (ADR-0821), and reads the provider transcript a
//! native index is rebuilt from.

use lervo_session_core::ports::Core;
use lervo_session_core::transcript::{Content, Input, Item};
use lervo_session_protocol::Identifier;

use crate::diagnostics::Field;
use crate::host::Host;
use crate::{carried, messages, rebuild};

/// Transcript items in one `transcript.read` page.
const TRANSCRIPT_PAGE: u64 = 500;
/// A transcript larger than this is not read whole, and the index stays as it is.
const MAX_TRANSCRIPT_ITEMS: usize = 100_000;
const MAX_TRANSCRIPT_TEXT_BYTES: usize = 64 * 1024 * 1024;
/// Carrying reads each segment once, so it keeps none in memory.
const NO_CACHE: usize = 0;

impl<C: Core> Host<C> {
    /// Carries the index of the session `session` continues to it before either mode starts, so
    /// the lane's conversation follows it (ADR-0821). The launch that starts the session names
    /// that one, `named`, and the session host keeps it until the carry is done, so every later
    /// start of the session carries it. The earlier index is first brought up to that session's
    /// own transcript, which holds the turns of its CLI conversation the index never did. Nothing
    /// is carried while the earlier session still runs here; a failure is recorded and does not
    /// stop the start. Either way, the next start of the session carries it.
    ///
    /// A carry the session before never finished comes first, since that session rotated to this
    /// one and never starts again. When its earlier session left no index to carry, nothing can
    /// carry it later, so it is recorded as `earlier_index_missing` and dropped.
    pub(crate) async fn carry(&self, session: &Identifier, workspace: &str, named: Option<String>) {
        let Some(continues) = self.continues(session, named).await else {
            return;
        };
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
        let pending = tokio::task::spawn_blocking(move || {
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
        let carrying = tokio::task::spawn_blocking(move || {
            let earlier = root.join(&continues);
            // A session whose index was never written, such as one that ran only in the CLI
            // conversation, gets one from its transcript here.
            if transcript.is_some() || (pending && earlier.is_dir()) {
                drop(rebuild::open_synced(&earlier, NO_CACHE, transcript)?);
            }
            carried::carry(&root, &own, &continues)
        })
        .await;
        match carrying {
            Ok(Ok(carried)) => Some(carried),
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

    fn runs(&self, session: &Identifier) -> bool {
        self.registry()
            .sessions
            .get(session)
            .is_some_and(|handle| handle.is_running())
    }

    /// The session `session` has yet to carry, kept from the launch that named it.
    async fn continues(&self, session: &Identifier, named: Option<String>) -> Option<String> {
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

    /// The projected transcript of the earlier session, or `None`, recorded, when it cannot be
    /// read whole; the earlier index is then carried as it is.
    async fn earlier_transcript(
        &self,
        session: &Identifier,
        workspace: &str,
        continues: &str,
    ) -> Option<Vec<Item>> {
        match self.transcript(workspace, Some(continues)).await {
            Ok(transcript) => Some(rebuild::projected(transcript)),
            Err(reason) => {
                let fields = [
                    ("session", Field::Code(session.as_str())),
                    ("reason", Field::Code(reason)),
                ];
                self.diagnostics.record("session.carry_unsynced", &fields);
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

    /// The provider transcript of the workspace's session, or of `session`, a session it ran
    /// before, read page by page. It fails with `transcript_unreadable` when the core does not
    /// answer a page and `transcript_too_large` past its bounds; the index then stays as it is.
    pub(crate) async fn transcript(
        &self,
        workspace: &str,
        session: Option<&str>,
    ) -> Result<Vec<Input>, &'static str> {
        let mut items = Vec::new();
        let mut bytes = 0;
        loop {
            let page = self
                .core
                .transcript(workspace, session, items.len() as u64, TRANSCRIPT_PAGE)
                .await
                .map_err(|_| "transcript_unreadable")?;
            let ended = page.complete || page.items.is_empty();
            for item in page.items {
                bytes += text_bytes(&item);
                items.push(item);
            }
            if items.len() > MAX_TRANSCRIPT_ITEMS || bytes > MAX_TRANSCRIPT_TEXT_BYTES {
                return Err("transcript_too_large");
            }
            if ended {
                return Ok(items);
            }
        }
    }
}

fn text_bytes(input: &Input) -> usize {
    match input {
        Input::Item {
            content:
                Content::UserMessage { text, .. }
                | Content::AgentMessage(text)
                | Content::Question { text, .. },
            ..
        } => text.len(),
        _ => 0,
    }
}
