use lervo_session_core::ports::{ConversationMode, Core, FailureCode};
use serde_json::{Map, Value, json};

use super::{AddedFolders, Projects};
use crate::commands::{
    ADD_PROJECT, LIST_REPOSITORIES, LIST_WORKSPACES, READ_PROJECTS_LOCATION, RENAME_PROJECT,
    UNDO_PROJECT_HOOKS,
};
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
        let listed = answer(LIST_WORKSPACES).await;
        let known = answer(LIST_REPOSITORIES).await;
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
            .is_some_and(|commands| commands.contains(&json!(RENAME_PROJECT)));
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

/// An added folder is listed and its hooks undone, so the start screen can show both.
#[tokio::test]
async fn a_folder_it_knows_is_added_listed_and_its_hooks_undone() {
    let home = tempfile::tempdir().expect("a folder");
    let folders = AddedFolders::made_in(home.path().to_owned()).expect("the folders");
    let core = InterfaceCore::new(Provider::Present, Team::None, Projects::None).adding(folders);
    let run = async |command: &str, name: &str, value: &Value| {
        let arguments = Map::from_iter([(name.to_owned(), value.clone())]);
        core.command(command, arguments).await
    };
    let location = run(READ_PROJECTS_LOCATION, "none", &Value::Null).await;
    assert_eq!(
        location.expect("a location").result["path"],
        json!(home.path())
    );
    for (name, status, undoes) in [
        ("argo", "installed", true),
        ("harbor", "not_installed", false),
    ] {
        let path = home.path().join(name);
        assert!(path.is_dir(), "{name}");
        let added = run(ADD_PROJECT, "path", &json!(path)).await;
        let added = added.expect(name).result;
        assert_eq!(added["root"], json!(path));
        assert_eq!(added["terminalHooks"]["status"], json!(status));
        let listed = run(LIST_REPOSITORIES, "path", &json!(path)).await;
        let listed = listed.expect(name).result;
        assert!(listed["repositories"].as_array().is_some_and(|known| {
            known
                .iter()
                .any(|project| project["projectId"] == added["projectId"])
        }));
        let undone = run(UNDO_PROJECT_HOOKS, "projectId", &added["projectId"]).await;
        assert_eq!(undone.is_ok(), undoes, "{name}");
    }
    let unknown = run(ADD_PROJECT, "path", &json!("/Users/owner/nowhere")).await;
    assert!(unknown.is_err());
}
