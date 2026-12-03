//! How the file keeps a line for a conversation that does not run.

use std::collections::BTreeMap;

use lervo_session_core::ports::ConversationNotice;
use lervo_session_core::transcript::NoticeValue;
use serde_json::{Value, json};

pub(super) fn written(notice: &ConversationNotice) -> Value {
    let parameters: serde_json::Map<String, Value> = notice
        .parameters
        .iter()
        .map(|(name, value)| {
            let value = match value {
                NoticeValue::Text(text) => json!(text),
                NoticeValue::Integer(number) => json!(number),
                NoticeValue::Flag(flag) => json!(flag),
            };
            (name.clone(), value)
        })
        .collect();
    json!({
        "session": notice.session,
        "code": notice.code,
        "parameters": parameters,
        "at": notice.created_at_ms,
    })
}

pub(super) fn read(value: &Value) -> Option<ConversationNotice> {
    let named = |name: &str| value.get(name)?.as_str().map(str::to_owned);
    let parameters = value.get("parameters")?.as_object()?.iter();
    let parameters = parameters.map(|(name, value)| {
        let value = match value {
            Value::String(text) => NoticeValue::Text(text.clone()),
            Value::Bool(flag) => NoticeValue::Flag(*flag),
            number => NoticeValue::Integer(number.as_i64()?),
        };
        Some((name.clone(), value))
    });
    Some(ConversationNotice {
        session: named("session")?,
        code: named("code")?,
        parameters: parameters.collect::<Option<BTreeMap<_, _>>>()?,
        created_at_ms: value.get("at")?.as_u64()?,
    })
}
