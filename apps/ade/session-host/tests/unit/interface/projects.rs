use lervo_session_core::ports::{ConversationMode, Core, FailureCode};
use serde_json::{Map, Value, json};

use super::Projects;
use crate::core::{InterfaceCore, Provider};
use crate::team::Team;

/// The window shows the first run only for a core that lists no project and manages projects.
#[tokio::test]
async fn a_core_without_projects_lists_nothing_and_manages_projects() {
    for (projects, repositories, workspaces) in [(Projects::Two, 2, 4), (Projects::None, 0, 0)] {
        let core = InterfaceCore::new(Provider::Present, Team::None, projects);
        let answer = async |command: &str| {
            let outcome = core.command(command, Map::new()).await;
            outcome.expect(command).result
        };
        let count = |list: &Value| list.as_array().map(Vec::len);
        let listed = answer("workspace.list").await;
        let known = answer("repository.list").await;
        assert_eq!(
            count(&listed["workspaces"]),
            Some(workspaces),
            "{projects:?}"
        );
        assert_eq!(
            count(&known["repositories"]),
            Some(repositories),
            "{projects:?}"
        );
        let manages = listed["commands"]
            .as_array()
            .is_some_and(|commands| commands.contains(&json!("project.rename")));
        assert_eq!(manages, projects == Projects::None, "{projects:?}");
    }
}

#[tokio::test]
async fn a_core_without_projects_has_no_workspace_to_open() {
    let core = InterfaceCore::new(Provider::Present, Team::None, Projects::None);
    let opened = core
        .open("wks_history", Some(ConversationMode::Native), Vec::new())
        .await;
    assert_eq!(
        opened.err().map(|failure| failure.code),
        Some(FailureCode::WorkspaceNotFound)
    );
}
