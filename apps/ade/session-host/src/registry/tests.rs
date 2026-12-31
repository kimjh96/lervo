use lervo_session_core::ports::ConversationMode;
use lervo_session_protocol::Identifier;

use super::{BetweenRuns, Registry};
use crate::session::{Command, Delivery, Run, SessionHandle};

fn turn(id: &str) -> Command {
    Command::Deliver(Delivery {
        delivery_id: id.to_owned(),
        text: String::new(),
        arrived: 0,
    })
}

fn id(turn: &Command) -> &str {
    match turn {
        Command::Deliver(delivery) => &delivery.delivery_id,
        _ => panic!("only delivered turns are kept here"),
    }
}

fn ids(turns: &[Command]) -> Vec<&str> {
    turns.iter().map(id).collect()
}

/// A turn that came as the next run was there passed the ones kept before it (pli_f66a2b1c).
#[test]
fn keeps_what_comes_for_the_next_run_until_that_run_was_handed_all_of_it() {
    let session = Identifier::try_from("ses_1").unwrap();
    let mut registry = Registry::default();
    let (first, _first_commands, first_run) = SessionHandle::new(ConversationMode::Native, 1);
    registry.insert_member(session.clone(), first.clone());
    registry.renewing = Some(BetweenRuns::new(session.clone(), &first));
    // The run that makes way still takes what comes, and leaves it for the next.
    assert!(registry.keep_for_next(&session, turn("early")).is_some());
    first_run.send_replace(Run::Ended);
    assert!(registry.keep_for_next(&session, turn("one")).is_none());
    let (next, _next_commands, _next_run) = SessionHandle::new(ConversationMode::Native, 2);
    registry.insert_member(session.clone(), next);
    assert!(registry.keep_for_next(&session, turn("two")).is_none());
    let other = Identifier::try_from("ses_2").unwrap();
    assert!(registry.keep_for_next(&other, turn("other")).is_some());

    assert_eq!(ids(&registry.kept_for_next(false)), ["one", "two"]);
    // It came while those were handed over, which had yet to end.
    assert!(registry.keep_for_next(&session, turn("three")).is_none());
    assert_eq!(ids(&registry.kept_for_next(true)), ["three"]);
    assert!(registry.kept_for_next(false).is_empty());
    assert!(registry.keep_for_next(&session, turn("four")).is_none());
    assert_eq!(ids(&registry.kept_for_next(true)), ["four"]);
    assert!(registry.kept_for_next(true).is_empty());
    assert!(registry.keep_for_next(&session, turn("five")).is_some());
}
