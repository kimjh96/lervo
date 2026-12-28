//! The failure lines a conversation shows, each with a code the Lervo core gives it: what a room
//! did in one conversation, and what happened to an agent's turn in another.

use std::path::Path;

use lervo_session_core::paging::item_id;
use lervo_session_protocol::ConversationItem;
use lervo_session_protocol::codec::encode;
use lervo_session_store::ConversationStore;
use serde_json::{Value, json};

use crate::seed::{CACHE_BYTES, FIRST_ITEM_MS};

/// One line: its code and what it carries.
pub type Notice = (&'static str, Value);

/// A path outside what an agent is responsible for, as deep as the repository's own.
const PATH: &str = "apps/ade/src/features/conversation/view/StartFailedText/StartFailedText.tsx";
const OUTSIDE: &str = "assignment_path_outside_responsibility";
const GIGABYTE: u64 = 1024 * 1024 * 1024;

/// What a room could not do, with the longest code each line has.
pub fn of_a_room() -> Vec<Notice> {
    vec![
        (
            "room_delivery_failed",
            json!({ "code": "room_resume_unavailable" }),
        ),
        (
            "commitment_gate_unchecked",
            json!({ "agent": "Mina", "reason": "store_unreadable" }),
        ),
        (
            "claim_conflict",
            json!({
                "agent": "Theo", "path": PATH, "code": OUTSIDE, "holder": "", "workspace": "",
            }),
        ),
        (
            "claim_unresolved",
            json!({ "path": PATH, "code": OUTSIDE, "holder": "", "workspace": "" }),
        ),
    ]
}

/// What happened to an agent's turn. A provider can end a failed turn with the subtype `success`.
/// The wait for memory comes last, since a later line would say it is over.
pub fn of_a_turn() -> Vec<Notice> {
    vec![
        ("provider_turn_failed", json!({ "subtype": "success" })),
        (
            "provider_turn_failed",
            json!({ "subtype": "error_during_execution" }),
        ),
        (
            "command_outgrew_memory",
            json!({
                "program": "node", "bytes": 13 * GIGABYTE, "limitBytes": 12 * GIGABYTE,
                "ended": false,
            }),
        ),
        ("work_waits_for_memory", json!({ "reason": "level_unread" })),
    ]
}

/// Appends `notices` to the index at `directory`, except the ones it already holds.
pub fn seed(directory: &Path, notices: Vec<Notice>) -> Result<(), Box<dyn std::error::Error>> {
    let mut store = ConversationStore::open(directory, CACHE_BYTES)?;
    for (position, (code, parameters)) in (0..).zip(notices) {
        if position < store.len() {
            continue;
        }
        let item: ConversationItem = serde_json::from_value(json!({
            "kind": "lervo_notice", "itemId": item_id(position), "state": "complete",
            "createdAtMs": FIRST_ITEM_MS + position * 1_000,
            "code": code, "parameters": parameters,
        }))?;
        store.append(&encode(&item)?)?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "../../tests/unit/interface/notices.rs"]
mod tests;
