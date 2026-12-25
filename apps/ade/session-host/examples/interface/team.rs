//! The scripted team: whether the core has one, and what it then offers and lists.

use lervo_session_core::ports::{Failure, FailureCode};
use serde_json::{Value, json};

/// Whether the scripted core has a team. With one, it lists two agents and routes rooms, so the
/// reply card's `@` offers names; without one it is the core the measurements compare against.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Team {
    #[default]
    None,
    Hired,
}

impl Team {
    /// The commands a core advertises because of its team.
    pub fn commands(self) -> &'static [&'static str] {
        match self {
            Self::None => &[],
            Self::Hired => &["agents.list", "room.route"],
        }
    }

    /// What `agents.list` answers for `project`. A core without a team refuses it, like any
    /// command it does not advertise.
    pub fn agents(self, project: Option<&Value>) -> Result<Value, Failure> {
        match self {
            Self::None => Err(Failure::new(FailureCode::ApplicationFailed)),
            Self::Hired => Ok(json!({
                "projectId": project,
                "agents": [
                    agent("agt_interface_mina", "Mina", "designer", "Designer"),
                    agent("agt_interface_theo", "Theo", "engineer", "Engineer"),
                ],
                "roles": [],
            })),
        }
    }
}

/// One agent of the scripted team, as `agents.list` lists it.
fn agent(id: &str, name: &str, role: &str, role_name: &str) -> Value {
    json!({
        "agentId": id,
        "displayName": name,
        "roleId": role,
        "roleName": role_name,
        "status": "active",
        "origin": "team",
        "revision": 1,
    })
}

#[cfg(test)]
mod tests {
    use lervo_session_core::ports::Core;
    use serde_json::{Map, json};

    use super::Team;
    use crate::core::{InterfaceCore, Provider};

    #[tokio::test]
    async fn only_a_core_with_a_team_offers_and_lists_agents() {
        let project = Map::from_iter([("projectId".to_owned(), json!("prj_interface_lervo"))]);
        for (team, names) in [(Team::None, vec![]), (Team::Hired, vec!["Mina", "Theo"])] {
            let core = InterfaceCore::new(Provider::Present, team);
            let listed = core.command("workspace.list", Map::new()).await;
            let offered = listed.is_ok_and(|outcome| {
                outcome.result["commands"]
                    .as_array()
                    .is_some_and(|commands| commands.contains(&json!("agents.list")))
            });
            assert_eq!(offered, team == Team::Hired, "{team:?}");
            let agents = core.command("agents.list", project.clone()).await;
            let listed: Vec<String> = agents
                .ok()
                .and_then(|outcome| outcome.result["agents"].as_array().cloned())
                .unwrap_or_default()
                .iter()
                .filter_map(|agent| agent["displayName"].as_str().map(str::to_owned))
                .collect();
            assert_eq!(listed, names, "{team:?}");
        }
    }
}
