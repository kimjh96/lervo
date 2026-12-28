//! The scripted team: whether the core has one, and what it then offers and lists.

use crate::commands::{JOIN_ROOM, LIST_AGENTS, ROUTE_ROOM};
use lervo_session_core::ports::{Failure, FailureCode};
use serde_json::{Value, json};

/// Whether the scripted core has a team. With one, it lists three agents and the roles it can hire,
/// its first agent leads every conversation, and the others join one when a reply mentions them, so
/// the reply card's `@` offers names and the hire menu opens; without one it is the core the
/// measurements compare against.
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
            Self::Hired => &[LIST_AGENTS, ROUTE_ROOM, JOIN_ROOM],
        }
    }

    /// What `agents.list` answers for `project`. A core without a team refuses it, like any
    /// command it does not advertise.
    pub fn agents(self, project: Option<&Value>) -> Result<Value, Failure> {
        match self {
            Self::None => Err(Failure::new(FailureCode::ApplicationFailed)),
            Self::Hired => Ok(json!({
                "projectId": project,
                "agents": AGENTS.iter().map(Agent::listed).collect::<Vec<Value>>(),
                "roles": [DESIGNER.hireable(), ENGINEER.hireable(), RESEARCHER.hireable()],
            })),
        }
    }

    /// The agent that leads every conversation, as `workspace.list` names it.
    pub fn lead(self) -> Option<&'static str> {
        match self {
            Self::None => None,
            Self::Hired => Some(AGENTS[0].id),
        }
    }
}

/// How an agent of the scripted team answers a join.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Joins {
    Started,
    /// The core refuses it with this code.
    Refused(&'static str),
}

/// An agent of the scripted team.
pub struct Agent {
    pub id: &'static str,
    pub name: &'static str,
    role: &'static Role,
    pub joins: Joins,
}

/// The team: its lead first, then one that joins a conversation and one whose provider is missing.
pub static AGENTS: [Agent; 3] = [
    Agent {
        id: "agt_interface_noor",
        name: "Noor",
        role: &ENGINEER,
        joins: Joins::Started,
    },
    Agent {
        id: "agt_interface_mina",
        name: "Mina",
        role: &DESIGNER,
        joins: Joins::Started,
    },
    Agent {
        id: "agt_interface_theo",
        name: "Theo",
        role: &ENGINEER,
        joins: Joins::Refused("provider_cli_unavailable"),
    },
];

/// A role of the scripted team.
struct Role {
    id: &'static str,
    name: &'static str,
    description: &'static str,
}

static DESIGNER: Role = Role {
    id: "designer",
    name: "Designer",
    description: "Shapes screens and checks how they look.",
};

static ENGINEER: Role = Role {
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

impl Agent {
    /// The agent as `agents.list` lists it.
    fn listed(&self) -> Value {
        json!({
            "agentId": self.id,
            "displayName": self.name,
            "roleId": self.role.id,
            "roleName": self.role.name,
            "status": "active",
            "origin": "team",
            "revision": 1,
        })
    }
}

#[cfg(test)]
#[path = "../../tests/unit/interface/team.rs"]
mod tests;
