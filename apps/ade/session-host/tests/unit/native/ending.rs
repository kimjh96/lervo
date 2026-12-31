//! When a provider that is to end is killed: its time counts from when the end began, however long
//! finding what to ask takes.

use std::time::{Duration, Instant};

use lervo_session_protocol::Identifier;
use lervo_session_stream::family::Inputs;
use lervo_session_stream::{StreamCommand, StreamProcess};

use super::{Ending, STOP_GRACE};
use crate::diagnostics::Diagnostics;
use crate::native::known::Known;

/// How long the look that finds what to ask waits for its turn here.
const LOOK_WAITS: Duration = Duration::from_millis(1500);

#[test]
fn counts_the_time_until_the_kill_from_when_the_end_began() {
    // The one thread for blocking work is taken, so the look waits as it does on a busy machine.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .max_blocking_threads(1)
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let mut process = StreamProcess::spawn(&StreamCommand {
            program: "/bin/sleep".to_owned(),
            arguments: vec!["60".to_owned()],
            environment: Vec::new(),
            environment_remove: Vec::new(),
            working_directory: std::env::temp_dir(),
            run: "ses_ending".to_owned(),
        })
        .unwrap();
        let known = Known::new(
            process.root(),
            Identifier::try_from("ses_ending").unwrap(),
            Diagnostics::disabled(),
            Inputs::default(),
        );
        let busy = tokio::task::spawn_blocking(|| std::thread::sleep(LOOK_WAITS));
        let mut ending = Ending::default();
        let kill = tokio::time::sleep(STOP_GRACE);
        tokio::pin!(kill);

        let began = Instant::now();
        ending.ask(&mut process, &known, kill.as_mut()).await;

        busy.await.unwrap();
        assert!(began.elapsed() >= LOOK_WAITS, "the look did not wait");
        let until = ending.until.expect("the provider was asked");
        assert!(until - began < STOP_GRACE + LOOK_WAITS / 2);
        assert_eq!(kill.deadline().into_std(), until, "the kill comes then");
        process.kill().await.unwrap();
    });
}
