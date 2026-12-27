//! A turn whose answer a hook held (ADR-0985), at the end of the seeded conversation: the agent
//! answers, a hook holds the turn, and the agent works on and speaks before the turn ends.

use std::path::Path;

use lervo_session_core::paging::item_id;
use lervo_session_protocol::ConversationItem;
use lervo_session_protocol::codec::encode;
use lervo_session_store::ConversationStore;
use serde_json::{Value, json};

use crate::seed::{CACHE_BYTES, FIRST_ITEM_MS};

const ANSWER: &str = "The flaky test is fixed. It read the clock before the server had answered, \
    so a slow run failed.\n\n- The test now waits for the answer itself.\n- 40 runs in a row passed.";

/// Appends the turn to the index at `directory`, after the items it holds.
pub fn turn(directory: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let mut store = ConversationStore::open(directory, CACHE_BYTES)?;
    for mut item in items() {
        let position = store.len();
        item["itemId"] = json!(item_id(position));
        item["createdAtMs"] = json!(FIRST_ITEM_MS + position * 1_000);
        item["state"] = json!("complete");
        let item: ConversationItem = serde_json::from_value(item)?;
        store.append(&encode(&item)?)?;
    }
    Ok(())
}

fn items() -> [Value; 9] {
    [
        json!({ "kind": "user_message", "text": "Fix the flaky test." }),
        ran("pnpm vitest run clock.test.ts"),
        says(ANSWER),
        notice("answer_held"),
        ran("lervo work list"),
        says("Next I read the record this fix belongs to."),
        ran("lervo work done"),
        says("The record is closed, and nothing else is open."),
        notice("turn_ended"),
    ]
}

fn says(text: &str) -> Value {
    json!({ "kind": "agent_message", "text": text })
}

fn ran(command: &str) -> Value {
    json!({
        "kind": "tool_activity",
        "tool": {
            "name": "Bash", "status": "succeeded", "calls": 1,
            "detail": { "subject": { "kind": "command", "text": command } },
        },
    })
}

fn notice(code: &str) -> Value {
    json!({ "kind": "lervo_notice", "code": code, "parameters": {} })
}
