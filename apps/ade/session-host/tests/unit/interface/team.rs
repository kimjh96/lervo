use lervo_session_core::ports::Core;
use serde_json::{Map, json};

use super::Team;
use crate::commands::{LIST_AGENTS, LIST_WORKSPACES};
use crate::core::{InterfaceCore, Provider};
use crate::projects::Projects;
use crate::workspaces::FIRST_PROJECT;

#[tokio::test]
async fn only_a_core_with_a_team_offers_and_lists_agents() {
    let project = Map::from_iter([("projectId".to_owned(), json!(FIRST_PROJECT))]);
    for (team, names) in [(Team::None, vec![]), (Team::Hired, vec!["Mina", "Theo"])] {
        let core = InterfaceCore::new(Provider::Present, team, Projects::Two);
        let listed = core.command(LIST_WORKSPACES, Map::new()).await;
        let offered = listed.is_ok_and(|outcome| {
            outcome.result["commands"]
                .as_array()
                .is_some_and(|commands| commands.contains(&json!(LIST_AGENTS)))
        });
        assert_eq!(offered, team == Team::Hired, "{team:?}");
        let agents = core.command(LIST_AGENTS, project.clone()).await;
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
