use lervo_session_core::ports::{Core, FailureCode};
use serde_json::{Map, json};
use tokio::time::Instant;

use super::{Ending, STARTS, WORKS_FOR};
use crate::commands::START_WORKSPACE;
use crate::core::{InterfaceCore, Provider};
use crate::projects::Projects;
use crate::team::Team;

#[tokio::test(start_paused = true)]
async fn a_scripted_start_works_for_a_while_and_then_fails_in_its_own_way() {
    let core = InterfaceCore::new(Provider::Present, Team::None, Projects::Two);
    for (begins, ending) in STARTS {
        let asked = Instant::now();
        let words = json!(format!("{begins} and say what changed"));
        let arguments = Map::from_iter([("instruction".to_owned(), words)]);
        let failure = core.command(START_WORKSPACE, arguments).await.err();
        let failure = failure.expect(begins);
        assert!(asked.elapsed() >= WORKS_FOR, "{begins}");
        match ending {
            Ending::Refused(code) => assert_eq!(failure.core_code.as_deref(), Some(code)),
            Ending::Unanswered => assert_eq!(failure.code, FailureCode::ApplicationTimeout),
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_start_the_script_does_not_name_fails_at_once() {
    let core = InterfaceCore::new(Provider::Present, Team::None, Projects::Two);
    let asked = Instant::now();
    let arguments = Map::from_iter([("instruction".to_owned(), json!("Anything else"))]);
    let failure = core.command(START_WORKSPACE, arguments).await.err();
    assert_eq!(
        failure.map(|failure| failure.code),
        Some(FailureCode::ApplicationFailed)
    );
    assert!(asked.elapsed().is_zero());
}
