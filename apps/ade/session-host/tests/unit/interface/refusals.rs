use lervo_session_core::ports::Core;
use serde_json::{Map, Value, json};

use super::{Changes, REFUSALS, REGISTRY_PATH, UNREAD};
use crate::commands::{LIST_AGENTS, LIST_WORKSPACES, READ_ATTENTION};
use crate::core::{InterfaceCore, Provider};
use crate::projects::Projects;
use crate::team::Team;
use crate::workspaces::{FIRST_PROJECT, SECOND_PROJECT};

fn core(changes: Changes) -> InterfaceCore {
    InterfaceCore::new(Provider::Present, Team::Hired, Projects::Two).offering(changes)
}

async fn offered(core: &InterfaceCore) -> Vec<Value> {
    let listed = core.command(LIST_WORKSPACES, Map::new()).await;
    listed
        .ok()
        .and_then(|outcome| outcome.result["commands"].as_array().cloned())
        .expect("the core lists its commands")
}

#[tokio::test]
async fn a_refusing_core_offers_each_change_and_refuses_it_with_its_code() {
    let core = core(Changes::Refused);
    let offered = offered(&core).await;
    for (command, code) in REFUSALS {
        assert!(offered.contains(&json!(command)), "{command}");
        let failure = core.command(command, Map::new()).await.err();
        let answered = failure.and_then(|failure| failure.core_code);
        assert_eq!(answered.as_deref(), Some(code), "{command}");
    }
}

#[tokio::test]
async fn a_refusing_core_says_which_checks_of_attention_did_not_finish() {
    let core = core(Changes::Refused);
    assert!(offered(&core).await.contains(&json!(READ_ATTENTION)));
    let read = core.command(READ_ATTENTION, Map::new()).await;
    let read = read.map(|outcome| outcome.result["unread"].clone());
    assert_eq!(read.ok(), Some(json!(UNREAD)));
}

#[tokio::test]
async fn only_the_second_project_s_team_cannot_be_read() {
    let core = core(Changes::Refused);
    let of = |project: &str| Map::from_iter([("projectId".to_owned(), json!(project))]);
    let failure = core.command(LIST_AGENTS, of(SECOND_PROJECT)).await.err();
    let code = failure.and_then(|failure| failure.core_code);
    assert_eq!(code.as_deref(), Some(REGISTRY_PATH));
    let first = core.command(LIST_AGENTS, of(FIRST_PROJECT)).await;
    assert!(first.is_ok());
}

#[tokio::test]
async fn any_other_core_offers_none_of_them() {
    let core = core(Changes::NotOffered);
    let offered = offered(&core).await;
    for command in Changes::Refused.commands() {
        assert!(!offered.contains(&json!(command)), "{command}");
    }
}
