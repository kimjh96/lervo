//! The scripted core's projects: whether it has any, what it then offers and lists, and what adding
//! a folder answers.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{Value, json};

/// The contract's own answers to adding a folder: hooks installed, and hooks kept out.
const ADDED: [&str; 2] = [
    include_str!(
        "../../../../../packages/session-host-contract/test/fixtures/core-link/results/project-add-hooks-installed.json"
    ),
    include_str!(
        "../../../../../packages/session-host-contract/test/fixtures/core-link/results/project-add-hooks-not-installed.json"
    ),
];
/// The contract's own answer to undoing the installed hooks.
const UNDONE: &str = include_str!(
    "../../../../../packages/session-host-contract/test/fixtures/core-link/results/project-hooks-undo.json"
);

/// The answers in `ADDED`, each about the folder its `name` names.
fn answers() -> impl Iterator<Item = Value> {
    ADDED
        .iter()
        .filter_map(|answer| serde_json::from_str(answer).ok())
}

/// The folders the scripted core can add, and those it added as `project.add` answered them.
#[derive(Default)]
pub struct AddedFolders {
    /// The folder `projects.location` answers, when folders were made in one.
    location: Option<PathBuf>,
    added: Mutex<Vec<Value>>,
}

impl AddedFolders {
    /// Makes one empty folder in `location` for each answer, since the shell takes a dropped folder
    /// only when it exists.
    pub fn made_in(location: PathBuf) -> std::io::Result<Self> {
        for answer in answers() {
            std::fs::create_dir_all(location.join(answer["name"].as_str().unwrap_or_default()))?;
        }
        Ok(Self {
            location: Some(location),
            added: Mutex::default(),
        })
    }

    /// Where its folders are, as `projects.location` answers.
    pub fn location(&self) -> Option<Value> {
        self.location.as_ref().map(|path| json!({ "path": path }))
    }

    /// Adds the folder at `path`, or none when no answer is about a folder of its name.
    pub fn add(&self, path: Option<&Value>) -> Option<Value> {
        let path = path?.as_str()?;
        let name = Path::new(path).file_name()?.to_str()?;
        let mut answer = answers().find(|answer| answer["name"] == name)?;
        answer["root"] = json!(path);
        self.added.lock().ok()?.push(answer.clone());
        Some(answer)
    }

    /// Puts back the hooks of the added project `id`.
    pub fn undo_hooks(&self, id: Option<&Value>) -> Option<Value> {
        let undone: Value = serde_json::from_str(UNDONE).ok()?;
        let added = self.added.lock().ok()?;
        let known = added
            .iter()
            .any(|project| Some(&project["projectId"]) == id);
        (known && Some(&undone["projectId"]) == id).then_some(undone)
    }

    /// The added projects, as `repository.list` lists them.
    pub fn listed(&self) -> Vec<Value> {
        let listed =
            |project: &Value| json!({ "projectId": project["projectId"], "name": project["name"] });
        self.added
            .lock()
            .map(|added| added.iter().map(listed).collect())
            .unwrap_or_default()
    }
}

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
            Self::None => &["project.add", "project.rename", "project.hooks.undo"],
        }
    }

    /// The repositories it starts with, as `repository.list` lists them.
    pub fn repositories(self) -> Vec<Value> {
        match self {
            Self::Two => vec![
                json!({ "projectId": "prj_interface_lervo", "name": "lervo" }),
                json!({ "projectId": "prj_interface_shiflo", "name": "shiflo" }),
            ],
            Self::None => Vec::new(),
        }
    }
}

#[cfg(test)]
#[path = "../../tests/unit/interface/projects.rs"]
mod tests;
