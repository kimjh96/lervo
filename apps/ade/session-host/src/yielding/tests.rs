use std::path::PathBuf;

use lervo_session_core::ports::{ConversationMode, Launch};
use lervo_session_pty::PtyError;
use lervo_session_stream::{StreamCommand, StreamError, StreamProcess};

use super::yielding;
use crate::diagnostics::Diagnostics;
use crate::{messages, terminal};

/// The scheduler's priority of utility work; a program's usual one is 31.
const UTILITY_PRIORITY: u32 = 20;

fn launch(program: &str, arguments: &[&str]) -> Launch {
    Launch {
        session_id: "session".to_owned(),
        workspace_id: "workspace".to_owned(),
        mode: ConversationMode::Native,
        provider: "any".to_owned(),
        program: program.to_owned(),
        arguments: arguments.iter().map(|&one| one.to_owned()).collect(),
        environment: Vec::new(),
        working_directory: PathBuf::from("/"),
        initial_input: None,
        initial_images: Vec::new(),
        environment_remove: Vec::new(),
        transcript: false,
        continues: None,
    }
}

fn start(launch: &Launch) -> Result<StreamProcess, StreamError> {
    let launch = yielding(launch, &Diagnostics::disabled());
    StreamProcess::spawn(&StreamCommand {
        run: "run".to_owned(),
        program: launch.program,
        arguments: launch.arguments,
        environment: launch.environment,
        environment_remove: launch.environment_remove,
        working_directory: launch.working_directory,
    })
}

async fn output(process: &mut StreamProcess) -> Result<String, StreamError> {
    let mut all = Vec::new();
    while let Some(chunk) = process.output().await? {
        all.extend(chunk);
    }
    Ok(String::from_utf8_lossy(&all).into_owned())
}

#[tokio::test]
async fn lowers_the_provider_and_what_a_command_starts_apart()
-> Result<(), Box<dyn std::error::Error>> {
    // The second look runs in a session of its own, as a tool that detaches from its shell does.
    let script = "ps -o pri= -p $$; perl -MPOSIX -e 'fork and wait or do { setsid; exec q(/bin/sh), q(-c), q(ps -o pri= -p $$) }'";
    let mut process = start(&launch("sh", &["-c", script]))?;
    let printed = output(&mut process).await?;
    let priorities = printed
        .split_whitespace()
        .map(str::parse)
        .collect::<Result<Vec<u32>, _>>()?;
    assert_eq!(priorities.len(), 2, "{printed}");
    assert!(
        priorities.iter().all(|&one| one <= UTILITY_PRIORITY),
        "{printed}"
    );
    Ok(())
}

#[tokio::test]
async fn keeps_the_providers_number_arguments_and_exit() -> Result<(), Box<dyn std::error::Error>> {
    let mut process = start(&launch(
        "sh",
        &["-c", "echo $$ \"$1\"; exit 7", "sh", "-c two"],
    ))?;
    let pid = process.id().ok_or("the process has a number")?;
    assert_eq!(output(&mut process).await?, format!("{pid} -c two\n"));
    assert_eq!(process.wait().await?.code, Some(7));
    Ok(())
}

#[test]
fn a_missing_program_still_fails_as_a_missing_program() -> Result<(), Box<dyn std::error::Error>> {
    for program in ["lervo-no-such-program", "/lervo/no-such-program"] {
        let missing = launch(program, &[]);
        assert!(matches!(
            start(&missing),
            Err(StreamError::Spawn(error)) if error.kind() == std::io::ErrorKind::NotFound
        ));
        let missing = yielding(&missing, &Diagnostics::disabled());
        let session = messages::identifier("session").ok_or("an identifier")?;
        assert!(matches!(
            terminal::prepare(&missing, session, 1),
            Err(PtyError::Missing(named)) if named == program
        ));
    }
    Ok(())
}

#[test]
fn looks_for_the_program_in_the_launchs_own_path() {
    let mut elsewhere = launch("sh", &[]);
    elsewhere.environment = vec![("PATH".to_owned(), "/lervo/nowhere".to_owned())];
    let kept = yielding(&elsewhere, &Diagnostics::disabled());
    assert_eq!(kept.program, "sh");
}
