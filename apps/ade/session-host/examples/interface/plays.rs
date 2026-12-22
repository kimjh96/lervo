//! The plays: scripted turns whose messages and tool lines arrive at set times, so a scene of the
//! real window meets the same arrivals on every run (ADE motion, "Conversation scroll"). A reply
//! `play <name> [<lead ms>]` runs one, after a lead that lets the scene take its place first.

use std::io::{self, Write};
use std::time::Duration;

use lervo_session_core::transcript::{Content, Input, ToolStatus};
use serde_json::{Value, json};

use crate::providers::TURN_END;
use crate::seed;

/// The word that starts a reply naming a play.
const PLAY: &str = "play ";
/// How long a play waits before its first event when the reply names no lead.
const LEAD: Duration = Duration::from_millis(800);
/// Marks a provider line that carries an event instead of reply text.
const EVENT_LINE: &str = "\u{1e}event ";
/// The agent a play's messages from another agent come from.
const PEER: &str = "Mira";

const SHORT: &str = "The focused tests pass.";
const LONG: &str = "I read the protocol specification and the generated schema, and they agree on \
    every field. The index stores items in fixed segments, so opening it reads only the offset \
    tables.\n\n- **Read** the limits and their tests.\n- **Changed** one constant.\n- **Left** \
    the event schema as it was.\n\n세션이 끝나면 마지막 256 KiB만 남기고 나머지 스크롤백은 해제합니다. \
    작업공간을 다시 열면 기록은 움직임 없이 그대로 나타납니다.\n\n```ts\nexport const maximum = 1024;\n\
    export const minimum = 12;\nexport const attempts = 5;\n```\n\nThe next step is to measure \
    first paint with the real webview.";
const GROWING: &str = "I started with the window's limits, since every other number follows from \
    them. The interface keeps at most six hundred items and asks for older pages as you scroll.\n\n\
    세션 호스트는 종료된 세션을 10분 동안 보관하고, 그 뒤에 스크롤백을 해제합니다.\n\n```ts\n\
    const limits = await read(\"limits\");\nconst pages = await read(\"pages\");\n\
    const rows = pages.flatMap((page) => page.rows);\nexport const kept = rows.slice(-600);\n```\n\n\
    | Step | Tool | Note |\n|---|---|---|\n| 1 | Read | The limits agree with the schema. |\n\
    | 2 | Grep | Three files name the limit. |\n| 3 | Bash | The focused tests pass. |\n\n\
    Nothing in this change touches the provider adapters or the event schema.";
/// Characters a growing reply gains at a time, and how often.
const GROWTH: usize = 12;
const GROWTH_INTERVAL: Duration = Duration::from_millis(40);

/// One thing a play shows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Event {
    /// A whole message of the agent.
    Say(String),
    /// A message from another agent.
    Hear(String),
    /// A finished call of the named tool.
    Tool(String),
    /// The start of a reply that grows.
    Begin,
    /// Text the growing reply gains.
    Grow(String),
}

impl Event {
    /// The provider line that carries the event.
    pub fn line(&self) -> String {
        let value = match self {
            Self::Say(text) => json!({ "say": text }),
            Self::Hear(text) => json!({ "hear": text }),
            Self::Tool(name) => json!({ "tool": name }),
            Self::Begin => json!({ "begin": "" }),
            Self::Grow(text) => json!({ "grow": text }),
        };
        format!("{EVENT_LINE}{value}")
    }

    /// The event a provider line carries, or none for reply text.
    pub fn read(line: &str) -> Option<Self> {
        let value: Value = serde_json::from_str(line.strip_prefix(EVENT_LINE)?).ok()?;
        let (kind, text) = value.as_object()?.iter().next()?;
        let text = text.as_str()?.to_owned();
        match kind.as_str() {
            "say" => Some(Self::Say(text)),
            "hear" => Some(Self::Hear(text)),
            "tool" => Some(Self::Tool(text)),
            "begin" => Some(Self::Begin),
            "grow" => Some(Self::Grow(text)),
            _ => None,
        }
    }

    /// What the event does to the conversation.
    pub fn input(self, created_at_ms: u64) -> Input {
        let content = match self {
            Self::Grow(text) => return Input::Delta(text),
            Self::Begin => {
                return Input::Start {
                    content: Content::AgentMessage(String::new()),
                    created_at_ms,
                };
            }
            Self::Say(text) => Content::AgentMessage(text),
            Self::Hear(text) => Content::PeerMessage {
                from: PEER.to_owned(),
                text,
                origin: None,
                from_agent_id: None,
            },
            Self::Tool(name) => Content::ToolActivity {
                detail: Some(seed::detail(&name).to_string()),
                name,
                status: ToolStatus::Succeeded,
                calls: 1,
            },
        };
        Input::Item {
            content,
            created_at_ms,
        }
    }
}

/// Events, each with the wait before it.
pub struct Play {
    lead: Duration,
    events: Vec<(Duration, Event)>,
}

impl Play {
    /// Writes the play's events at their times, then the end of the turn.
    pub fn write(&self, out: &mut impl Write) -> io::Result<()> {
        std::thread::sleep(self.lead);
        for (wait, event) in &self.events {
            std::thread::sleep(*wait);
            writeln!(out, "{}", event.line())?;
            out.flush()?;
        }
        writeln!(out, "{TURN_END}")?;
        out.flush()
    }
}

/// The play a reply names, or none for any other reply.
pub fn named(reply: &str) -> Option<Play> {
    let mut words = reply.strip_prefix(PLAY)?.split_whitespace();
    let events = events(words.next()?)?;
    let lead = match words.next() {
        Some(ms) => Duration::from_millis(ms.parse().ok()?),
        None => LEAD,
    };
    Some(Play { lead, events })
}

fn events(name: &str) -> Option<Vec<(Duration, Event)>> {
    let events = match name {
        "arrivals" => every(500, (0..8).map(said)),
        "many" => every(350, (0..12).map(said)),
        // A run of tool lines, words, and a second run that ends the turn, so its last line stands
        // at the end of the conversation.
        "tools" => every(
            400,
            tools(5)
                .chain([Event::Say(SHORT.to_owned())])
                .chain(tools(3)),
        ),
        "growing" => growing(),
        // Several agents' messages and tool lines, eleven of them within a second.
        "burst" => every(
            90,
            (0..11).map(|at| match at % 4 {
                0 => Event::Hear(format!("{at}. {SHORT}")),
                1 => Event::Tool("Read".to_owned()),
                2 => said(at),
                _ => Event::Tool("Bash".to_owned()),
            }),
        ),
        _ => return None,
    };
    Some(events)
}

fn every(ms: u64, events: impl Iterator<Item = Event>) -> Vec<(Duration, Event)> {
    events
        .map(|event| (Duration::from_millis(ms), event))
        .collect()
}

/// Short and long messages in turn, each named by its place so a captured frame shows their order.
fn said(at: usize) -> Event {
    let text = if at.is_multiple_of(2) { SHORT } else { LONG };
    Event::Say(format!("{at}. {text}"))
}

fn tools(count: usize) -> impl Iterator<Item = Event> {
    ["Read", "Grep", "Bash", "Edit"]
        .into_iter()
        .cycle()
        .take(count)
        .map(|name| Event::Tool(name.to_owned()))
}

fn growing() -> Vec<(Duration, Event)> {
    let characters: Vec<char> = GROWING.chars().collect();
    let growth = characters
        .chunks(GROWTH)
        .map(|piece| (GROWTH_INTERVAL, Event::Grow(piece.iter().collect())));
    [(Duration::ZERO, Event::Begin)]
        .into_iter()
        .chain(growth)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_event_reads_back_from_its_line() {
        for name in ["arrivals", "many", "tools", "growing", "burst"] {
            let play = events(name).unwrap_or_default();
            assert!(!play.is_empty(), "{name}");
            for (_, event) in play {
                assert_eq!(Event::read(&event.line()), Some(event));
            }
        }
        assert_eq!(Event::read("The focused tests pass.\n"), None);
    }

    #[test]
    fn a_reply_names_a_play_and_its_lead_or_none() {
        assert_eq!(
            named("play burst 2500").map(|play| play.lead),
            Some(Duration::from_millis(2500))
        );
        assert_eq!(named("play burst").map(|play| play.lead), Some(LEAD));
        for reply in ["play unknown", "play burst soon", "Play burst", "play"] {
            assert!(named(reply).is_none(), "{reply}");
        }
    }

    #[test]
    fn a_growing_reply_ends_whole() {
        let grown: String = growing()
            .into_iter()
            .filter_map(|(_, event)| match event {
                Event::Grow(text) => Some(text),
                _ => None,
            })
            .collect();
        assert_eq!(grown, GROWING);
    }
}
