use lervo_session_core::ports::Core;
use serde_json::{Map, Value, json};

use crate::commands::{JOIN_ROOM, ROUTE_ROOM};
use crate::core::{InterfaceCore, Provider};
use crate::projects::Projects;
use crate::rooms::AGENT_NOT_FOUND;
use crate::team::Team;
use crate::workspaces::{HISTORY_SESSION, WORKSPACES};

const NOOR: &str = "agt_interface_noor";
const MINA: &str = "agt_interface_mina";
const THEO: &str = "agt_interface_theo";

fn hired() -> InterfaceCore {
    InterfaceCore::new(Provider::Present, Team::Hired, Projects::Two)
}

fn arguments(given: &[(&str, &str)]) -> Map<String, Value> {
    let mut arguments = Map::from_iter([("workspaceId".to_owned(), json!(WORKSPACES[0].id))]);
    arguments.extend(
        given
            .iter()
            .map(|(name, value)| ((*name).to_owned(), json!(value))),
    );
    arguments
}

#[tokio::test]
async fn a_turn_goes_to_the_agents_it_mentions_in_its_own_order() {
    let core = hired();
    for (text, agents) in [
        ("Look at this", vec![]),
        ("@Mina look at this", vec![MINA]),
        ("@Theo and @Mina, then @Noor", vec![THEO, MINA, NOOR]),
    ] {
        let routed = core.command(ROUTE_ROOM, arguments(&[("text", text)]));
        let routed = routed.await.expect(text).result;
        assert_eq!(routed["agents"], json!(agents), "{text}");
    }
}

#[tokio::test]
async fn an_agent_joins_in_a_session_of_its_own_that_starts_with_the_turn() {
    let core = hired();
    let turn = "@Mina look at this";
    let joined = core.command(
        JOIN_ROOM,
        arguments(&[("agentId", MINA), ("instruction", turn)]),
    );
    let joined = joined.await.expect("a join");
    let launch = joined.launch.expect("a launch");
    assert_eq!(joined.result["sessionId"], json!(launch.session_id));
    assert_eq!(joined.result["agentId"], json!(MINA));
    assert_ne!(launch.session_id, HISTORY_SESSION);
    assert_eq!(launch.workspace_id, WORKSPACES[0].id);
    assert_eq!(launch.initial_input.as_deref(), Some(turn));
}

#[tokio::test]
async fn an_agent_without_its_provider_and_one_the_team_lacks_do_not_join() {
    let core = hired();
    for (agent, code) in [
        (THEO, "provider_cli_unavailable"),
        ("agt_interface_nobody", AGENT_NOT_FOUND),
    ] {
        let joined = core.command(JOIN_ROOM, arguments(&[("agentId", agent)]));
        let failure = joined.await.expect_err(agent);
        assert_eq!(failure.core_code.as_deref(), Some(code));
    }
}

#[tokio::test]
async fn a_core_without_a_team_neither_routes_nor_joins() {
    let core = InterfaceCore::new(Provider::Present, Team::None, Projects::Two);
    for command in [ROUTE_ROOM, JOIN_ROOM] {
        let answered = core.command(command, arguments(&[("agentId", MINA), ("text", "@Mina")]));
        assert!(answered.await.is_err(), "{command}");
    }
}
