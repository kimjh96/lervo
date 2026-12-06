//! Translation between the domain's conversation items and the protocol's.

use lervo_session_core::paging::item_id;
use lervo_session_core::transcript::{
    Content, Item, NoticeValue, PeerOrigin, PeerRelation, ToolStatus,
};
use lervo_session_protocol::{
    AgentMessageItem, AgentMessageItemKind, AgentMessageItemState, AgentMessageItemText, Code,
    ConversationItem, EpochMilliseconds, Identifier, LervoNoticeItem, LervoNoticeItemKind,
    LervoNoticeItemState, Parameters, ParametersKey, ParametersValue, ParametersValueString,
    PeerMessageItem, PeerMessageItemFrom, PeerMessageItemKind, PeerMessageItemOrigin,
    PeerMessageItemOriginRelation, PeerMessageItemState, PeerMessageItemText, QuestionItem,
    QuestionItemKind, QuestionItemState, QuestionItemText, ToolActivityItem, ToolActivityItemKind,
    ToolActivityItemState, ToolActivityItemTool, ToolActivityItemToolName,
    ToolActivityItemToolStatus, UserMessageItem, UserMessageItemKind, UserMessageItemState,
    UserMessageItemText,
};

/// The code of the item that replaces one the provider adapter produced outside the protocol's
/// limits. It keeps every position filled, so the index and the live transcript never diverge.
pub const ITEM_INVALID: &str = "conversation_item_invalid";

/// The protocol's origin for a peer message's `origin` (ADR-0670).
fn wire_origin(origin: &PeerOrigin) -> Option<PeerMessageItemOrigin> {
    Some(PeerMessageItemOrigin {
        workspace_id: Identifier::try_from(origin.workspace_id.as_str()).ok()?,
        relation: origin.relation.map(|relation| match relation {
            PeerRelation::Parent => PeerMessageItemOriginRelation::Parent,
            PeerRelation::Sub => PeerMessageItemOriginRelation::Sub,
            PeerRelation::Own => PeerMessageItemOriginRelation::Own,
        }),
    })
}

/// The protocol item for `item`, or the `conversation_item_invalid` notice in its place. `None`
/// means even the notice failed to build, which the generated types make possible but the fixed
/// code and an `item_id` never cause; the caller then treats the index as damaged.
pub fn to_wire(item: &Item) -> Option<ConversationItem> {
    let id = item_id(item.position);
    convert(item, &id).or_else(|| {
        let item_id = Identifier::try_from(id.as_str()).ok()?;
        notice(
            item_id,
            EpochMilliseconds(item.created_at_ms),
            ITEM_INVALID,
            std::iter::empty(),
        )
    })
}

fn convert(item: &Item, id: &str) -> Option<ConversationItem> {
    let item_id = Identifier::try_from(id).ok()?;
    let created_at_ms = EpochMilliseconds(item.created_at_ms);
    let streaming = item.streaming;
    Some(match &item.content {
        Content::UserMessage { text, images } => ConversationItem::from(UserMessageItem {
            created_at_ms,
            // Marks outside the protocol are dropped; the message still shows.
            images: images
                .as_deref()
                .and_then(|json| serde_json::from_str(json).ok())
                .unwrap_or_default(),
            item_id,
            kind: UserMessageItemKind::UserMessage,
            state: if streaming {
                UserMessageItemState::Streaming
            } else {
                UserMessageItemState::Complete
            },
            text: UserMessageItemText::try_from(text.as_str()).ok()?,
        }),
        Content::AgentMessage(text) => ConversationItem::from(AgentMessageItem {
            created_at_ms,
            item_id,
            kind: AgentMessageItemKind::AgentMessage,
            state: if streaming {
                AgentMessageItemState::Streaming
            } else {
                AgentMessageItemState::Complete
            },
            text: AgentMessageItemText::try_from(text.as_str()).ok()?,
        }),
        Content::Question { text, choices } => ConversationItem::from(QuestionItem {
            // Choices outside the protocol are dropped; the question still shows.
            choices: choices
                .as_deref()
                .and_then(|json| serde_json::from_str(json).ok()),
            created_at_ms,
            item_id,
            kind: QuestionItemKind::Question,
            state: if streaming {
                QuestionItemState::Streaming
            } else {
                QuestionItemState::Complete
            },
            text: QuestionItemText::try_from(text.as_str()).ok()?,
        }),
        Content::PeerMessage {
            from,
            text,
            origin,
            from_agent_id,
        } => {
            if streaming {
                return None;
            }
            ConversationItem::from(PeerMessageItem {
                created_at_ms,
                item_id,
                kind: PeerMessageItemKind::PeerMessage,
                state: PeerMessageItemState::Complete,
                from: PeerMessageItemFrom::try_from(from.as_str()).ok()?,
                text: PeerMessageItemText::try_from(text.as_str()).ok()?,
                // An origin outside the protocol is dropped; the message stays, hidden in a room.
                origin: origin.as_ref().and_then(wire_origin),
                // So is a sender outside it; the message then shows as from another session.
                from_agent_id: from_agent_id
                    .as_deref()
                    .and_then(|agent| Identifier::try_from(agent).ok()),
            })
        }
        Content::ToolActivity {
            name,
            status,
            calls,
            detail,
        } => ConversationItem::from(ToolActivityItem {
            created_at_ms,
            item_id,
            kind: ToolActivityItemKind::ToolActivity,
            state: if streaming {
                ToolActivityItemState::Streaming
            } else {
                ToolActivityItemState::Complete
            },
            tool: ToolActivityItemTool {
                calls: std::num::NonZeroU64::new(*calls)?,
                // A detail outside the protocol is dropped; the line still shows the call.
                detail: detail
                    .as_deref()
                    .and_then(|json| serde_json::from_str(json).ok()),
                name: ToolActivityItemToolName::try_from(name.as_str()).ok()?,
                status: match status {
                    ToolStatus::Running => ToolActivityItemToolStatus::Running,
                    ToolStatus::Succeeded => ToolActivityItemToolStatus::Succeeded,
                    ToolStatus::Failed => ToolActivityItemToolStatus::Failed,
                },
            },
        }),
        Content::LervoNotice { code, parameters } => {
            if streaming {
                return None;
            }
            notice(item_id, created_at_ms, code, parameters.iter())?
        }
    })
}

fn notice<'a>(
    item_id: Identifier,
    created_at_ms: EpochMilliseconds,
    code: &str,
    parameters: impl ExactSizeIterator<Item = (&'a String, &'a NoticeValue)>,
) -> Option<ConversationItem> {
    if parameters.len() > 16 {
        return None;
    }
    let mut wire = std::collections::HashMap::new();
    for (name, value) in parameters {
        let value = match value {
            NoticeValue::Text(text) => {
                ParametersValue::String(ParametersValueString::try_from(text.as_str()).ok()?)
            }
            NoticeValue::Integer(number) => ParametersValue::Integer(*number),
            NoticeValue::Flag(flag) => ParametersValue::Boolean(*flag),
        };
        wire.insert(ParametersKey::try_from(name.as_str()).ok()?, value);
    }
    Some(ConversationItem::from(LervoNoticeItem {
        code: Code::try_from(code).ok()?,
        created_at_ms,
        item_id,
        kind: LervoNoticeItemKind::LervoNotice,
        parameters: Parameters(wire),
        state: LervoNoticeItemState::Complete,
    }))
}

#[cfg(test)]
mod tests {
    use lervo_session_core::transcript::{
        Content, Item, NoticeValue, PeerOrigin, PeerRelation, ToolStatus,
    };
    use lervo_session_protocol::{ConversationItem, ParametersValue};

    use super::{ITEM_INVALID, to_wire};

    fn item(content: Content, streaming: bool) -> Item {
        Item {
            position: 26,
            created_at_ms: 5,
            content,
            streaming,
        }
    }

    #[test]
    fn translates_each_kind_with_its_position_identifier() {
        let Some(ConversationItem::AgentMessageItem(agent)) =
            to_wire(&item(Content::AgentMessage("Done.".to_owned()), true))
        else {
            panic!("expected an agent message");
        };
        assert_eq!(
            (agent.item_id.as_str(), agent.text.as_str()),
            ("i1a", "Done.")
        );
        assert_eq!(serde_json::to_value(agent.state).unwrap(), "streaming");
        let tool = Content::ToolActivity {
            name: "Edit".to_owned(),
            status: ToolStatus::Succeeded,
            calls: 3,
            detail: None,
        };
        assert!(matches!(
            to_wire(&item(tool, false)),
            Some(ConversationItem::ToolActivityItem(_))
        ));
    }

    #[test]
    fn sends_image_marks_within_the_protocol_and_drops_ones_outside_it() {
        let said = |images: &str| Content::UserMessage {
            text: "See this".to_owned(),
            images: Some(images.to_owned()),
        };
        let valid =
            r#"[{"mediaType":"image/png","width":1568,"height":980},{"mediaType":"image/jpeg"}]"#;
        let Some(ConversationItem::UserMessageItem(sent)) = to_wire(&item(said(valid), false))
        else {
            panic!("expected a user message");
        };
        let images = serde_json::to_value(sent.images).unwrap();
        assert_eq!(images[0]["width"], 1568);
        assert_eq!(images[1]["mediaType"], "image/jpeg");
        for invalid in [r#"[]"#, r#"[{"mediaType":"image/tiff"}]"#, "not json"] {
            let Some(ConversationItem::UserMessageItem(sent)) =
                to_wire(&item(said(invalid), false))
            else {
                panic!("expected a user message");
            };
            assert!(sent.images.is_empty(), "{invalid}");
        }
    }

    #[test]
    fn sends_a_tool_detail_within_the_protocol_and_drops_one_outside_it() {
        let tool = |detail: &str| Content::ToolActivity {
            name: "Edit".to_owned(),
            status: ToolStatus::Succeeded,
            calls: 1,
            detail: Some(detail.to_owned()),
        };
        let valid = r#"{"subject":{"kind":"path","text":"src/login.ts"},"counts":{"added":1,"removed":1},"lervo":{"command":"knowledge query","subject":"limits"},"preview":{"format":"diff","lines":["-a","+b"],"omittedLines":0,"omittedAt":2}}"#;
        let Some(ConversationItem::ToolActivityItem(sent)) = to_wire(&item(tool(valid), false))
        else {
            panic!("expected a tool line");
        };
        let detail = serde_json::to_value(sent.tool.detail).unwrap();
        assert_eq!(detail["subject"]["text"], "src/login.ts");
        assert_eq!(detail["preview"]["lines"][1], "+b");
        assert_eq!(detail["lervo"]["command"], "knowledge query");
        for invalid in [
            r#"{"subject":{"kind":"path","text":""}}"#,
            r#"{"counts":{}}"#,
            r#"{"subject":{"kind":"command","text":"lervo x"},"lervo":{"command":"Knowledge Query"}}"#,
            "not json",
        ] {
            let Some(ConversationItem::ToolActivityItem(sent)) =
                to_wire(&item(tool(invalid), false))
            else {
                panic!("expected a tool line");
            };
            assert!(sent.tool.detail.is_none(), "{invalid}");
        }
    }

    /// The sentence a newer core sends with a notice reaches the interface as it came, up to the
    /// protocol's 256 characters.
    #[test]
    fn carries_a_notice_sentence() {
        let notice = |sentence: String| Content::LervoNotice {
            code: "room_from_a_newer_core".to_owned(),
            parameters: std::collections::BTreeMap::from([(
                "sentence".to_owned(),
                NoticeValue::Text(sentence),
            )]),
        };
        let sent = |sentence: String| match to_wire(&item(notice(sentence), false)) {
            Some(ConversationItem::LervoNoticeItem(sent)) => sent,
            _ => panic!("expected a notice"),
        };
        let longest = "가".repeat(256);
        let Some(ParametersValue::String(text)) = sent(longest.clone())
            .parameters
            .0
            .into_iter()
            .find_map(|(name, value)| (name.as_str() == "sentence").then_some(value))
        else {
            panic!("expected the sentence");
        };
        assert_eq!(text.as_str(), longest);
        assert_eq!(sent("a".repeat(257)).code.as_str(), ITEM_INVALID);
    }

    #[test]
    fn replaces_an_item_outside_the_protocol_limits_with_a_notice() {
        let unnamed = Content::ToolActivity {
            name: String::new(),
            status: ToolStatus::Running,
            calls: 1,
            detail: None,
        };
        let Some(ConversationItem::LervoNoticeItem(notice)) = to_wire(&item(unnamed, false)) else {
            panic!("expected the replacement notice");
        };
        assert_eq!(
            (notice.code.as_str(), notice.item_id.as_str()),
            (ITEM_INVALID, "i1a")
        );
    }

    #[test]
    fn carries_a_peer_message_sender_and_drops_one_outside_the_protocol() {
        let peer = |agent: &str| Content::PeerMessage {
            from: "Yuna".to_owned(),
            text: "Fix the footer.".to_owned(),
            origin: None,
            from_agent_id: Some(agent.to_owned()),
        };
        let Some(ConversationItem::PeerMessageItem(kept)) = to_wire(&item(peer("agt_yuna"), false))
        else {
            panic!("expected a peer message");
        };
        assert_eq!(
            serde_json::to_value(&kept).unwrap()["fromAgentId"],
            serde_json::json!("agt_yuna")
        );
        let Some(ConversationItem::PeerMessageItem(dropped)) =
            to_wire(&item(peer("not an identifier"), false))
        else {
            panic!("the message stays without its sender");
        };
        assert!(dropped.from_agent_id.is_none());
    }

    #[test]
    fn carries_a_peer_message_origin_and_drops_one_outside_the_protocol() {
        let peer = |workspace_id: &str| Content::PeerMessage {
            from: "Yuna".to_owned(),
            text: "Fix the footer.".to_owned(),
            origin: Some(PeerOrigin {
                workspace_id: workspace_id.to_owned(),
                relation: Some(PeerRelation::Sub),
            }),
            from_agent_id: None,
        };
        let Some(ConversationItem::PeerMessageItem(kept)) = to_wire(&item(peer("wsp_sub"), false))
        else {
            panic!("expected a peer message");
        };
        assert_eq!(
            serde_json::to_value(kept.origin).unwrap(),
            serde_json::json!({ "workspaceId": "wsp_sub", "relation": "sub" })
        );
        let Some(ConversationItem::PeerMessageItem(dropped)) =
            to_wire(&item(peer("not an identifier"), false))
        else {
            panic!("the message stays without its origin");
        };
        assert!(dropped.origin.is_none());
    }
}
