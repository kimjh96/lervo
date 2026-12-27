//! The scripted core's projects: whether it has any, and what it then offers and lists.

use serde_json::{Value, json};

/// Whether the scripted core has projects. Without one it lists nothing and can add one, as a Lervo
/// core does before its first project, so the window shows the first run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Projects {
    Two,
    None,
}

impl Projects {
    /// The project commands it advertises. The window takes a core that can rename projects as one
    /// that manages them, and shows the first run only for such a core.
    pub fn commands(self) -> &'static [&'static str] {
        match self {
            Self::Two => &[],
            Self::None => &["project.add", "project.rename"],
        }
    }

    /// The repositories `repository.list` answers.
    pub fn repositories(self) -> Value {
        match self {
            Self::Two => json!([
                { "projectId": "prj_interface_lervo", "name": "lervo" },
                { "projectId": "prj_interface_shiflo", "name": "shiflo" },
            ]),
            Self::None => json!([]),
        }
    }
}

#[cfg(test)]
#[path = "../../tests/unit/interface/projects.rs"]
mod tests;
