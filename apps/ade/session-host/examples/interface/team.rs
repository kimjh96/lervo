//! The scripted team: whether the core has one, and what it then offers and lists.

use lervo_session_core::ports::{Failure, FailureCode};
use serde_json::{Value, json};

/// Whether the scripted core has a team. With one, it lists two agents, the roles it can hire, and
/// routes rooms, so the reply card's `@` offers names and the hire menu opens; without one it is the
/// core the measurements compare against.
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
                    agent("agt_interface_mina", "Mina", &DESIGNER),
                    agent("agt_interface_theo", "Theo", &ENGINEER),
                ],
                "roles": [DESIGNER.hireable(), ENGINEER.hireable(), RESEARCHER.hireable()],
            })),
        }
    }
}

/// A role of the scripted team.
struct Role {
    id: &'static str,
    name: &'static str,
    description: &'static str,
}

const DESIGNER: Role = Role {
    id: "designer",
    name: "Designer",
    description: "Shapes screens and checks how they look.",
};

const ENGINEER: Role = Role {
    id: "engineer",
    name: "Engineer",
    description: "Builds and fixes the product.",
};

/// The role no agent holds, so the hire menu shows both of its groups.
const RESEARCHER: Role = Role {
    id: "researcher",
    name: "Researcher",
    description: "Finds out what is not known yet.",
};

impl Role {
    /// The role as `agents.list` offers it for hiring.
    fn hireable(&self) -> Value {
        json!({
            "roleId": self.id,
            "name": self.name,
            "description": self.description,
            "source": "built_in",
        })
    }
}

/// One agent of the scripted team, as `agents.list` lists it.
fn agent(id: &str, name: &str, role: &Role) -> Value {
    json!({
        "agentId": id,
        "displayName": name,
        "roleId": role.id,
        "roleName": role.name,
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

    #[test]
    fn a_team_offers_the_roles_its_agents_hold_and_one_that_nobody_holds() {
        let listed = Team::Hired.agents(None).expect("a team lists its agents");
        let ids = |list: &str| -> Vec<&str> {
            let entries = listed[list].as_array().expect(list);
            entries
                .iter()
                .filter_map(|entry| entry["roleId"].as_str())
                .collect()
        };
        assert_eq!(ids("agents"), ["designer", "engineer"]);
        assert_eq!(ids("roles"), ["designer", "engineer", "researcher"]);
        let roles = listed["roles"].as_array().expect("roles");
        assert!(roles.iter().all(|role| role["source"] == "built_in"));
    }
}
