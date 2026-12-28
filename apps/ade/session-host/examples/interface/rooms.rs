//! The scripted rooms: whom a turn goes to, and an agent that joins with it.

use lervo_session_core::ports::{CommandOutcome, Failure};
use serde_json::{Map, Value, json};

use crate::core::refused;
use crate::launches::{Runs, launch};
use crate::team::{AGENTS, Joins};
use crate::workspaces::Workspace;

/// The core's code for an agent that the team lacks.
pub const AGENT_NOT_FOUND: &str = "agent_not_found";

/// What `room.route` answers for a turn of `text`: the agents it mentions, in the order it does.
pub fn route(text: &str) -> Value {
    let mut mentioned: Vec<(usize, &str)> = AGENTS
        .iter()
        .filter_map(|agent| Some((text.find(&format!("@{}", agent.name))?, agent.id)))
        .collect();
    mentioned.sort_unstable();
    let agents: Vec<&str> = mentioned.into_iter().map(|(_, id)| id).collect();
    json!({ "agents": agents })
}

/// What `room.join` answers for `workspace`: the agent's own session, whose provider starts with
/// the turn the join carries, or the refusal of an agent that cannot start.
pub fn join(
    workspace: &Workspace,
    arguments: &Map<String, Value>,
) -> Result<CommandOutcome, Failure> {
    let text = |name: &str| arguments.get(name).and_then(Value::as_str);
    let agent = AGENTS
        .iter()
        .find(|agent| Some(agent.id) == text("agentId"))
        .ok_or_else(|| refused(AGENT_NOT_FOUND))?;
    if let Joins::Refused(code) = agent.joins {
        return Err(refused(code));
    }
    let session = format!("{}_{}", workspace.session, agent.id);
    let first = text("instruction").map(str::to_owned);
    let launch = launch(session.clone(), workspace.id, Runs::Echo, first)?;
    let result = Map::from_iter([
        ("workspaceId".to_owned(), json!(workspace.id)),
        ("sessionId".to_owned(), json!(session)),
        ("agentId".to_owned(), json!(agent.id)),
        ("provider".to_owned(), json!(launch.provider)),
        ("resumed".to_owned(), json!(false)),
    ]);
    Ok(CommandOutcome {
        result,
        launch: Some(launch),
    })
}

#[cfg(test)]
#[path = "../../tests/unit/interface/rooms.rs"]
mod tests;
