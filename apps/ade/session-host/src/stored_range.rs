//! Ranges of a conversation whose session does not run, read from the index it left (ADE
//! sessions, "Reopening a conversation"). A conversation then shows its newest page while its
//! session starts, rather than after.

use std::path::{Path, PathBuf};

use lervo_session_core::paging::{Direction, page};
use lervo_session_protocol::codec::decode_record;
use lervo_session_protocol::{ConversationItem, Identifier, RequestFailedMessageCode};
use lervo_session_store::{ConversationStore, StoreError};

use crate::diagnostics::Diagnostics;
use crate::session::Reply;
use crate::{index_damage, messages, transcript_mark};

/// One range a stopped session's index answers.
pub(crate) struct StoredRange {
    pub(crate) request: Identifier,
    pub(crate) session: Identifier,
    pub(crate) anchor: Option<String>,
    pub(crate) direction: Direction,
    pub(crate) limit: u64,
    /// Whether only an index brought to its transcript answers.
    pub(crate) synced: bool,
}

/// Answers `range` from the index in `directory` off the async workers. An index that is missing,
/// damaged, or being rebuilt by a session that starts answers as no session would:
/// `session_not_found`, which the interface already handles by opening the session. So does one
/// that was never brought to its transcript, when the range asks for a `synced` one: its session's
/// open would put rows between those the page shows. A damaged
/// segment it finds drops the index's transcript mark, so the session's next open rebuilds it. An
/// index a starting session cuts meanwhile can look damaged too; that costs the next open a whole
/// read, never an item.
pub(crate) fn answer(
    directory: PathBuf,
    range: StoredRange,
    reply: Reply,
    diagnostics: Diagnostics,
) {
    tokio::spawn(async move {
        let StoredRange {
            request,
            session,
            anchor,
            direction,
            limit,
            synced,
        } = range;
        let found_in = session.as_str().to_owned();
        let read = tokio::task::spawn_blocking(move || {
            if synced && !brought_to_transcript(&directory) {
                return None;
            }
            let range = (anchor.as_deref(), direction, limit);
            answered(&directory, &found_in, range, &diagnostics)
        })
        .await
        .ok()
        .flatten();
        reply.send(match read {
            Some((items, has_earlier, has_later)) => {
                messages::stored_page(&request, &session, items, has_earlier, has_later)
            }
            None => messages::failed(&request, RequestFailedMessageCode::SessionNotFound),
        });
    });
}

/// Whether the index in `directory` was brought to its session's transcript, which leaves a mark.
/// The items after the mark came live, so the index holds what the transcript held then.
fn brought_to_transcript(directory: &Path) -> bool {
    matches!(transcript_mark::read(directory), Ok(Some(_)))
}

/// The page `range` reads from the index in `directory`, or `None` when it cannot answer; a
/// damaged segment the read finds drops the transcript mark of `session`'s index.
fn answered(
    directory: &Path,
    session: &str,
    (anchor, direction, limit): (Option<&str>, Direction, u64),
    diagnostics: &Diagnostics,
) -> Option<(Vec<ConversationItem>, bool, bool)> {
    let read = read(directory, anchor, direction, limit);
    if matches!(read, Err(Unanswered::Damaged)) {
        index_damage::found(directory, session, diagnostics);
    }
    read.ok()
}

/// Why the index of a session that does not run cannot answer a range.
#[derive(Debug, PartialEq, Eq)]
enum Unanswered {
    /// A segment the range reads is damaged.
    Damaged,
    /// Anything else: no index, a range outside it, or an item that does not decode.
    Otherwise,
}

/// The page's items and whether items lie before and after it.
fn read(
    directory: &Path,
    anchor: Option<&str>,
    direction: Direction,
    limit: u64,
) -> Result<(Vec<ConversationItem>, bool, bool), Unanswered> {
    // Each read opens the index anew, so nothing is cached for a session that is not running.
    let mut store = ConversationStore::open_read_only(directory, 0)
        .ok()
        .flatten()
        .ok_or(Unanswered::Otherwise)?;
    let page = page(store.len(), anchor, direction, limit).map_err(|_| Unanswered::Otherwise)?;
    let records = store
        .read(page.start, page.end)
        .map_err(|error| match error {
            StoreError::Corrupt { .. } => Unanswered::Damaged,
            _ => Unanswered::Otherwise,
        })?;
    let items = records
        .iter()
        .map(|record| decode_record::<ConversationItem>(record).ok())
        .collect::<Option<Vec<_>>>()
        .ok_or(Unanswered::Otherwise)?;
    Ok((items, page.has_earlier, page.has_later))
}

#[cfg(test)]
mod tests {
    use lervo_session_core::paging::{Direction, ITEMS_PER_SEGMENT};
    use lervo_session_store::ConversationStore;

    use super::{Unanswered, answered, read};
    use crate::diagnostics::Diagnostics;
    use crate::transcript_mark::{self, Resume};

    #[test]
    fn tells_a_damaged_segment_from_an_index_that_cannot_answer_otherwise() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ses_1");
        let range = (None, Direction::After, 10);
        let resume = Resume {
            after: "m1".to_owned(),
            kept: ITEMS_PER_SEGMENT,
        };
        assert!(answered(&path, "ses_1", range, &Diagnostics::disabled()).is_none());
        assert_eq!(
            read(&path, None, Direction::After, 10).unwrap_err(),
            Unanswered::Otherwise
        );

        let mut store = ConversationStore::open(&path, 0).unwrap();
        for _ in 0..=ITEMS_PER_SEGMENT {
            store.append(b"not an item").unwrap();
        }
        drop(store);
        transcript_mark::write(&path, &resume).unwrap();
        assert_eq!(
            read(&path, None, Direction::After, 10).unwrap_err(),
            Unanswered::Otherwise
        );
        // An index that cannot answer otherwise keeps its mark.
        assert!(answered(&path, "ses_1", range, &Diagnostics::disabled()).is_none());
        assert_eq!(transcript_mark::read(&path).unwrap(), Some(resume));

        let segment = path.join("0000000000000000.seg");
        let length = std::fs::metadata(&segment).unwrap().len();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&segment)
            .unwrap()
            .set_len(length - 3)
            .unwrap();
        assert_eq!(
            read(&path, None, Direction::After, 10).unwrap_err(),
            Unanswered::Damaged
        );
        // A damaged one drops it, so the session's next open reads whole and rebuilds.
        assert!(answered(&path, "ses_1", range, &Diagnostics::disabled()).is_none());
        assert_eq!(transcript_mark::read(&path).unwrap(), None);
    }
}
