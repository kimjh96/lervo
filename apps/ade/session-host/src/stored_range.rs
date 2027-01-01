//! Ranges of a conversation whose session does not run, read from the index it left (ADE
//! sessions, "Reopening a conversation"). A conversation then shows its newest page while its
//! session starts, rather than after.

use std::path::{Path, PathBuf};

use lervo_session_core::paging::{Direction, page};
use lervo_session_protocol::codec::decode_record;
use lervo_session_protocol::{ConversationItem, Identifier, RequestFailedMessageCode};
use lervo_session_store::{ConversationStore, StoreError};

use crate::diagnostics::{Diagnostics, Field};
use crate::native::TURN_ENDED;
use crate::session::Reply;
use crate::{index_damage, messages, transcript_mark};

/// One range a stopped session's index answers.
pub(crate) struct StoredRange {
    pub(crate) request: Identifier,
    pub(crate) session: Identifier,
    pub(crate) anchor: Option<String>,
    pub(crate) direction: Direction,
    pub(crate) limit: u64,
    /// Whether only an index that holds all its transcript held answers, up to its end.
    pub(crate) synced: bool,
}

/// Answers `range` from the index in `directory` off the async workers. An index that is missing,
/// damaged, or being rebuilt by a session that starts answers as no session would:
/// `session_not_found`, which the interface already handles by opening the session. So does one
/// that may lack what its transcript holds, when the range asks for a `synced` one: its session's
/// open would put rows between those the page shows, or after them (`Lacks`). A damaged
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
            let range = (anchor.as_deref(), direction, limit);
            let page = answered(&directory, &found_in, range, &diagnostics)?;
            match lacks(&directory, &page) {
                Some(why) if synced => {
                    held(&found_in, why, &diagnostics);
                    None
                }
                _ => Some(page),
            }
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

/// A page's items, and whether items lie before and after it.
type Page = (Vec<ConversationItem>, bool, bool);

/// Why an index may lack what its session's transcript holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Lacks {
    /// No start brought it to the transcript, which leaves a mark: it may lack rows anywhere.
    NeverRead,
    /// The session ran in a terminal since, which writes no index.
    RanInTerminal,
    /// It does not tell that its last turn ended: the session host went away while a turn ran, and
    /// the agent may have said more.
    TurnOpen,
}

impl Lacks {
    fn code(self) -> &'static str {
        match self {
            Self::NeverRead => "never_read",
            Self::RanInTerminal => "ran_in_terminal",
            Self::TurnOpen => "turn_open",
        }
    }
}

/// Why `page` of the index in `directory` may not show all that its transcript held up to its end,
/// or `None` when it does. What came after the mark came live, to a session host that stayed until
/// the turn ended.
fn lacks(directory: &Path, (items, _, has_later): &Page) -> Option<Lacks> {
    if !matches!(transcript_mark::read(directory), Ok(Some(_))) {
        Some(Lacks::NeverRead)
    } else if transcript_mark::ran_in_terminal(directory) {
        Some(Lacks::RanInTerminal)
    } else if *has_later || !ends_with_its_turn(items) {
        Some(Lacks::TurnOpen)
    } else {
        None
    }
}

/// Whether nothing was said after the last turn ended; lines of Lervo may follow it.
fn ends_with_its_turn(items: &[ConversationItem]) -> bool {
    items
        .iter()
        .rev()
        .map_while(|item| match item {
            ConversationItem::LervoNoticeItem(notice) => Some(notice),
            _ => None,
        })
        .any(|notice| notice.code.as_str() == TURN_ENDED)
}

/// Records that the saved rows of `session` were held back, and why: the conversation then shows
/// once its session runs.
fn held(session: &str, why: Lacks, diagnostics: &Diagnostics) {
    let fields = [
        ("session", Field::Code(session)),
        ("reason", Field::Code(why.code())),
    ];
    diagnostics.record("session.saved_page_held", &fields);
}

/// The page `range` reads from the index in `directory`, or `None` when it cannot answer; a
/// damaged segment the read finds drops the transcript mark of `session`'s index.
fn answered(
    directory: &Path,
    session: &str,
    (anchor, direction, limit): (Option<&str>, Direction, u64),
    diagnostics: &Diagnostics,
) -> Option<Page> {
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

/// The page `range` names, or why there is none.
fn read(
    directory: &Path,
    anchor: Option<&str>,
    direction: Direction,
    limit: u64,
) -> Result<Page, Unanswered> {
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

    use lervo_session_protocol::ConversationItem;
    use serde_json::{Value, json};

    use super::{Lacks, Unanswered, answered, lacks, read};
    use crate::diagnostics::Diagnostics;
    use crate::transcript_mark::{self, Resume};

    fn item(mut fields: Value) -> ConversationItem {
        fields["itemId"] = json!("i0");
        fields["createdAtMs"] = json!(1);
        fields["state"] = json!("complete");
        serde_json::from_value(fields).unwrap()
    }

    fn said(text: &str) -> ConversationItem {
        item(json!({"kind": "agent_message", "text": text}))
    }

    fn notice(code: &str) -> ConversationItem {
        item(json!({"kind": "lervo_notice", "code": code, "parameters": {}}))
    }

    #[test]
    fn tells_what_an_index_may_lack_of_its_transcript() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ses_1");
        std::fs::create_dir(&path).unwrap();
        let ended = || (vec![said("done"), notice("turn_ended")], false, false);
        assert_eq!(lacks(&path, &ended()), Some(Lacks::NeverRead));

        let resume = Resume {
            after: "m1".to_owned(),
            kept: 1,
        };
        transcript_mark::write(&path, &resume).unwrap();
        assert_eq!(lacks(&path, &ended()), None);
        // Lines of Lervo may follow the turn's end, and words that follow it start another turn.
        let lines = vec![said("done"), notice("turn_ended"), notice("work_mentions")];
        assert_eq!(lacks(&path, &(lines, true, false)), None);
        for open in [
            vec![],
            vec![said("on my way")],
            vec![notice("turn_ended"), said("on my way")],
            vec![notice("turn_ended"), said("so"), notice("work_mentions")],
        ] {
            assert_eq!(lacks(&path, &(open, false, false)), Some(Lacks::TurnOpen));
        }

        // What is said in a terminal reaches the transcript alone, until an open reads it.
        transcript_mark::note_terminal(&path).unwrap();
        assert_eq!(lacks(&path, &ended()), Some(Lacks::RanInTerminal));
        assert_eq!(transcript_mark::read(&path).unwrap(), Some(resume.clone()));
        transcript_mark::write(&path, &resume).unwrap();
        assert_eq!(lacks(&path, &ended()), None);
    }

    #[test]
    fn a_terminal_leaves_no_note_beside_an_index_without_a_mark() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ses_1");
        transcript_mark::note_terminal(&path).unwrap();
        assert!(!path.exists());
    }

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
