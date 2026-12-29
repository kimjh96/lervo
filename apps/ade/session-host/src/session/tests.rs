use std::time::Duration;

use super::{Command, Delivery, Fanout, Run, SessionHandle, unserved};
use crate::subscriber::{Output, Subscriber};
use lervo_session_core::ports::ConversationMode;
use lervo_session_protocol::Identifier;
use tokio::sync::{mpsc, watch};

#[tokio::test]
async fn leaves_nothing_queued_unanswered_when_a_session_ends() {
    let (handle, mut commands, _ended) = SessionHandle::new(ConversationMode::Native, 1);
    let deliver = |delivery: &str| {
        Command::Deliver(Delivery {
            delivery_id: delivery.to_owned(),
            text: "turn".to_owned(),
            arrived: 0,
        })
    };
    assert!(handle.send(deliver("dlv_1")).await);
    assert!(handle.send(Command::Stop).await);
    assert!(handle.send(deliver("dlv_2")).await);
    let left = unserved(&mut commands);
    let [
        Command::Deliver(Delivery {
            delivery_id: first, ..
        }),
        Command::Stop,
        Command::Deliver(Delivery {
            delivery_id: second,
            ..
        }),
    ] = &left[..]
    else {
        panic!("everything queued, in order");
    };
    assert_eq!((first.as_str(), second.as_str()), ("dlv_1", "dlv_2"));
    // The queue is closed, so a later delivery is refused instead of lost.
    assert!(!handle.send(deliver("dlv_3")).await);
}

#[tokio::test]
async fn waits_for_the_end_of_the_process_within_a_deadline() {
    let (handle, _commands, ended) = SessionHandle::new(ConversationMode::Cli, 1);
    assert!(!handle.ended_within(Duration::from_millis(20)).await);
    assert!(handle.is_running());
    ended.send_replace(Run::Ended);
    assert!(handle.ended_within(Duration::from_millis(20)).await);
    assert!(!handle.is_running());
}

#[tokio::test]
async fn counts_a_session_occupied_from_its_start_until_it_says_otherwise_and_never_after_it_ended()
{
    let (handle, _commands, run) = SessionHandle::new(ConversationMode::Native, 1);
    assert!(handle.is_occupied(), "a session that starts");
    let fanout = Fanout::new(
        Identifier::try_from("ses_1").unwrap(),
        run,
        crate::watch::spawn(),
    );
    fanout.occupied(false);
    assert!(!handle.is_occupied());
    assert!(handle.is_running());
    fanout.occupied(true);
    assert!(handle.is_occupied());
    let mut fanout = fanout;
    fanout.change(lervo_session_core::status::SessionEvent::Exited(
        lervo_session_core::status::EndReason::Completed,
    ));
    fanout.occupied(true);
    assert!(!handle.is_occupied(), "an ended session stays ended");
    assert!(!handle.is_running());
}

#[tokio::test]
async fn lets_a_session_rest_that_only_a_rooms_lane_follows() {
    let mut fanout = Fanout::new(
        Identifier::try_from("ses_1").unwrap(),
        watch::channel(Run::Occupied).0,
        crate::watch::spawn(),
    );
    let (sender, _queue) = mpsc::unbounded_channel();
    let output = |connection| Output::new(connection, sender.clone());
    fanout.subscribe(Subscriber::new(output(1)).following(), true);
    assert!(!fanout.attended());
    // The conversation opened on its own keeps it running until it closes.
    fanout.subscribe(Subscriber::new(output(2)), true);
    assert!(fanout.attended());
    fanout.detach(2);
    assert!(!fanout.attended());
}

#[tokio::test]
async fn counts_an_actor_that_exited_as_ended() {
    let (handle, commands, ended) = SessionHandle::new(ConversationMode::Cli, 1);
    drop((commands, ended));
    assert!(handle.ended_within(Duration::from_millis(20)).await);
    assert!(handle.is_gone());
}
