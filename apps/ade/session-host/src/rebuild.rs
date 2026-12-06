//! Rebuilding a native conversation's index from the provider's own transcript, the canonical
//! conversation (invariant 4): turns from the CLI conversation, which leaves no items in the
//! index, appear in the native conversation, and a damaged index heals. Lervo's own lines, such as
//! the work a turn's mentions carried, are not in the transcript; they stay at their times.

use std::collections::{BTreeSet, VecDeque};
use std::path::Path;

use lervo_session_core::paging::{ITEMS_PER_SEGMENT, item_id};
use lervo_session_core::transcript::{Change, Content, Input, Item, Transcript};
use lervo_session_protocol::codec::{decode_record, encode};
use lervo_session_protocol::{ConversationItem, Identifier, LervoNoticeItem};
use lervo_session_store::{ConversationStore, StoreError, retention};

use crate::images;
use crate::items::to_wire;

/// The items `transcript` places, as the live transcript would: long text splits the same way.
pub(crate) fn projected(transcript: Vec<Input>) -> Vec<Item> {
    let mut projection = Transcript::new(0);
    let mut items = Vec::new();
    for input in transcript {
        for change in projection.apply(input) {
            if let Change::Appended(item) | Change::Completed(item) = change
                && !item.streaming
            {
                items.push(item);
            }
        }
    }
    items
}

/// Removes everything in `directory` but the images its messages carried, which the rebuilt items
/// name by the same identity.
fn clear_keeping_images(directory: &Path) -> std::io::Result<()> {
    for entry in std::fs::read_dir(directory)? {
        let entry = entry?;
        let keep = entry
            .file_name()
            .to_string_lossy()
            .starts_with(images::PREFIX);
        if keep {
            continue;
        }
        if entry.file_type()?.is_dir() {
            std::fs::remove_dir_all(entry.path())?;
        } else {
            std::fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

/// What the index holds besides the transcript's items.
struct Kept {
    /// Its Lervo lines, in their order, from the segments that could be read.
    lines: Vec<LervoNoticeItem>,
    /// A sealed segment is damaged: the index is rebuilt whatever it holds, and the lines of that
    /// segment are lost with it.
    damaged: bool,
}

/// The Lervo notices of `store` whose codes no transcript item has, in their order: lines the
/// session host, the core, and the live stream added, such as `work_mentions` and
/// `provider_turn_failed`, which the transcript never holds. A notice whose code the transcript
/// does have, such as `turn_ended`, comes from the transcript.
fn kept(store: &mut ConversationStore, items: &[Item]) -> Result<Kept, StoreError> {
    let transcript_codes: BTreeSet<&str> = items
        .iter()
        .filter_map(|item| match &item.content {
            Content::LervoNotice { code, .. } => Some(code.as_str()),
            _ => None,
        })
        .collect();
    let mut lines = Vec::new();
    let mut damaged = false;
    let mut start = 0;
    while start < store.len() {
        let end = store.len().min(start + ITEMS_PER_SEGMENT);
        let records = match store.read(start, end) {
            Ok(records) => records,
            Err(StoreError::Corrupt { .. }) => {
                damaged = true;
                start = end;
                continue;
            }
            Err(error) => return Err(error),
        };
        for record in records {
            if let Ok(ConversationItem::LervoNoticeItem(notice)) = decode_record(&record)
                && !transcript_codes.contains(notice.code.as_str())
            {
                lines.push(notice);
            }
        }
        start = end;
    }
    Ok(Kept { lines, damaged })
}

/// Opens the index in `directory`. When the transcript `items` differ in number from the items
/// the index holds besides its Lervo lines, or a sealed segment is damaged, it replaces the index
/// with them and the Lervo lines it could read, each line before the first item made after it.
/// An empty transcript, such as one the provider did not keep, never replaces anything.
pub(crate) fn open_synced(
    directory: &Path,
    cache_bytes: usize,
    items: Option<Vec<Item>>,
) -> Result<ConversationStore, StoreError> {
    let mut store = ConversationStore::open(directory, cache_bytes)?;
    let Some(items) = items else {
        return Ok(store);
    };
    if items.is_empty() {
        return Ok(store);
    }
    let Kept { lines, damaged } = kept(&mut store, &items)?;
    if !damaged && store.len() - lines.len() as u64 == items.len() as u64 {
        return Ok(store);
    }
    drop(store);
    clear_keeping_images(directory)?;
    retention::touch(directory)?;
    let mut store = ConversationStore::open(directory, cache_bytes)?;
    let mut lines = VecDeque::from(lines);
    for mut item in items {
        while lines
            .front()
            .is_some_and(|line| line.created_at_ms.0 < item.created_at_ms)
        {
            let Some(line) = lines.pop_front() else { break };
            append_line(&mut store, line)?;
        }
        item.position = store.len();
        // An item that cannot be encoded ends the rebuild; the items before it stay.
        let Some(record) = to_wire(&item).and_then(|wire| encode(&wire).ok()) else {
            return Ok(store);
        };
        store.append(&record)?;
    }
    for line in lines {
        append_line(&mut store, line)?;
    }
    Ok(store)
}

/// Appends a kept Lervo line at the index's end, named by its new position.
fn append_line(store: &mut ConversationStore, mut line: LervoNoticeItem) -> Result<(), StoreError> {
    let Ok(id) = Identifier::try_from(item_id(store.len()).as_str()) else {
        return Ok(());
    };
    line.item_id = id;
    if let Ok(record) = encode(&ConversationItem::from(line)) {
        store.append(&record)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use lervo_session_core::transcript::{Content, Input, Item, NoticeValue};
    use lervo_session_protocol::ConversationItem;
    use lervo_session_protocol::codec::{decode_record, encode};
    use lervo_session_store::ConversationStore;

    use super::{open_synced, projected};
    use crate::items::to_wire;

    fn said(text: &str, at: u64) -> Input {
        Input::Item {
            content: Content::UserMessage {
                text: text.to_owned(),
                images: None,
            },
            created_at_ms: at,
        }
    }

    #[test]
    fn replaces_an_index_that_differs_from_the_transcript_and_keeps_one_that_matches() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ses_1");
        let mut store = ConversationStore::open(&path, 1024).unwrap();
        store.append(b"native only").unwrap();
        drop(store);

        let transcript = vec![
            said("from the terminal", 1),
            said("and the conversation", 2),
        ];
        let store = open_synced(&path, 1024, Some(projected(transcript.clone()))).unwrap();
        assert_eq!(store.len(), 2);
        drop(store);

        let store = open_synced(&path, 1024, Some(projected(transcript))).unwrap();
        assert_eq!(store.len(), 2);
        drop(store);

        let store = open_synced(&path, 1024, Some(Vec::new())).unwrap();
        assert_eq!(store.len(), 2);
    }

    fn notice(code: &str, at: u64) -> Content {
        let mut parameters = BTreeMap::new();
        parameters.insert(
            "names".to_owned(),
            NoticeValue::Text(format!("{code} {at}")),
        );
        Content::LervoNotice {
            code: code.to_owned(),
            parameters,
        }
    }

    /// Writes `contents` into a new index at `path`, as the live session would have.
    fn live_index(path: &std::path::Path, contents: Vec<(Content, u64)>) {
        let mut store = ConversationStore::open(path, 1024).unwrap();
        for (content, created_at_ms) in contents {
            let item = Item {
                position: store.len(),
                created_at_ms,
                content,
                streaming: false,
            };
            store
                .append(&encode(&to_wire(&item).unwrap()).unwrap())
                .unwrap();
        }
    }

    /// Each item of the index as its kind, its code or text, and whether its identifier names
    /// its position.
    fn read_back(store: &mut ConversationStore) -> Vec<(String, bool)> {
        let records = store.read(0, store.len()).unwrap();
        records
            .iter()
            .enumerate()
            .map(|(position, record)| {
                let item: ConversationItem = decode_record(record).unwrap();
                let value = serde_json::to_value(&item).unwrap();
                let id = value["itemId"].as_str().unwrap().to_owned();
                let what = match &item {
                    ConversationItem::LervoNoticeItem(notice) => notice.code.as_str().to_owned(),
                    _ => value["text"].as_str().unwrap_or_default().to_owned(),
                };
                (what, id == format!("i{position:x}"))
            })
            .collect()
    }

    #[test]
    fn keeps_the_lervo_lines_of_an_index_it_rebuilds_at_their_times() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ses_1");
        live_index(
            &path,
            vec![
                (
                    Content::UserMessage {
                        text: "first".to_owned(),
                        images: None,
                    },
                    1,
                ),
                (Content::AgentMessage("asked @Haru".to_owned()), 2),
                (notice("turn_ended", 3), 3),
                (notice("work_mentions", 4), 4),
            ],
        );

        // A turn from the CLI conversation after the native one, and the transcript's own turn
        // ends; the live index's work line is in no transcript.
        let turn_end = |at| Input::Item {
            content: notice("turn_ended", at),
            created_at_ms: at,
        };
        let transcript = vec![
            said("first", 1),
            Input::Item {
                content: Content::AgentMessage("asked @Haru".to_owned()),
                created_at_ms: 2,
            },
            turn_end(3),
            said("from the terminal", 5),
            turn_end(6),
        ];
        let mut store = open_synced(&path, 1024, Some(projected(transcript.clone()))).unwrap();
        let kept: Vec<(String, bool)> = [
            "first",
            "asked @Haru",
            "turn_ended",
            "work_mentions",
            "from the terminal",
            "turn_ended",
        ]
        .into_iter()
        .map(|what| (what.to_owned(), true))
        .collect();
        assert_eq!(read_back(&mut store), kept);
        drop(store);

        // Opened again with the same transcript, the index differs only by its Lervo line and
        // stays as it is.
        let mut store = open_synced(&path, 1024, Some(projected(transcript))).unwrap();
        assert_eq!(read_back(&mut store), kept);
    }

    #[test]
    fn rebuilds_an_index_with_a_damaged_segment_from_the_transcript() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ses_1");
        let count = super::ITEMS_PER_SEGMENT + 44;
        live_index(
            &path,
            (0..count)
                .map(|at| (Content::AgentMessage(format!("said {at}")), at))
                .collect(),
        );
        let segment = path.join("0000000000000000.seg");
        let length = std::fs::metadata(&segment).unwrap().len();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&segment)
            .unwrap()
            .set_len(length - 3)
            .unwrap();

        let transcript: Vec<Input> = (0..=count)
            .map(|at| Input::Item {
                content: Content::AgentMessage(format!("said {at}")),
                created_at_ms: at,
            })
            .collect();
        let mut store = open_synced(&path, 1024, Some(projected(transcript))).unwrap();
        assert_eq!(store.len(), count + 1);
        assert!(read_back(&mut store).iter().all(|(_, named)| *named));
    }

    #[test]
    fn leaves_an_index_that_differs_from_the_transcript_only_by_lervo_lines() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ses_1");
        live_index(
            &path,
            vec![
                (
                    Content::UserMessage {
                        text: "first".to_owned(),
                        images: None,
                    },
                    1,
                ),
                (notice("work_mentions", 2), 2),
                (notice("work_next", 3), 3),
            ],
        );
        let modified = std::fs::read_dir(&path)
            .unwrap()
            .map(|entry| entry.unwrap().metadata().unwrap().modified().unwrap())
            .max();

        let mut store = open_synced(&path, 1024, Some(projected(vec![said("first", 1)]))).unwrap();
        assert_eq!(store.len(), 3);
        assert_eq!(read_back(&mut store)[1].0, "work_mentions");
        let after = std::fs::read_dir(&path)
            .unwrap()
            .map(|entry| entry.unwrap().metadata().unwrap().modified().unwrap())
            .max();
        assert_eq!(after, modified);
    }
}
