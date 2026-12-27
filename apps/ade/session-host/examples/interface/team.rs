//! The scripted team: whether the core has one, and what it then offers and lists.

use lervo_session_core::ports::{Failure, FailureCode};
use serde_json::{Value, json};

/// The command that lists the agents of a project and the roles it can hire.
pub const LIST_AGENTS: &str = "agents.list";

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
            Self::Hired => &[LIST_AGENTS, "room.route"],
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
#[path = "../../tests/unit/interface/team.rs"]
mod tests;
