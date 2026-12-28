//! A session host with a scripted core, so the real shell and webview run without the Lervo core
//! or a provider: the interface harness scenarios and visual checks (ADE performance,
//! "Measurement").
//!
//! `cargo run --release -p lervo-session-host --example interface -- serve <state-dir>` seeds a
//! native conversation of 100,000 items and serves until SIGINT or SIGTERM. The shell reaches it
//! with `LERVO_SESSION_HOST_DIR=<state-dir>`. Served `without-provider` after the state directory,
//! it refuses every open with `provider_cli_unavailable`; served `with-team`, it lists three
//! agents and the roles it can hire, so the reply card's `@` offers the agents and the hire menu
//! opens; the first agent leads every conversation, and a reply that mentions the others makes one
//! join and is refused for the other, whose provider is missing.
//! Served `without-projects`, it lists nothing and can add a project, so the window shows the first
//! run; its state directory then holds the folders it can add, where `projects.location` says.
//! Served `with-held-answer`, the seeded conversation ends with a turn whose answer a hook held.
//! Served `refusing`, it has a team, offers the changes a person makes and refuses each, and seeds
//! two conversations with failure lines, so every place that shows a failure can be seen. Otherwise
//! the scripted core lists four workspaces:
//!
//! - `wks_history`, a native conversation over the seeded items;
//! - `wks_stream`, a native conversation whose provider streams timestamped deltas after each
//!   reply;
//! - `wks_echo`, a CLI conversation whose provider echoes what is typed;
//! - `wks_deploy`, an empty native conversation in a second repository.
//!
//! It starts no work: a start whose instruction `starts` names fails after a while, as a refusal or
//! with no answer in time, and any other fails at once.
//!
//! The providers are this example itself: `emit` streams, and `echo` answers each reply with
//! itself, or slowly until stopped for a reply that starts with `slow`. A reply that starts as
//! `decoder::HELD_SEND` waits before it reaches the provider, as on a busy Mac.

mod commands;
mod core;
mod decoder;
mod held;
mod images;
mod launches;
mod notices;
mod projects;
mod providers;
mod refusals;
mod rooms;
mod seed;
mod starts;
mod team;
mod workspaces;

use std::path::PathBuf;
use std::process::ExitCode;

use lervo_session_host::paths::Layout;
use lervo_session_host::serve::run;
use lervo_session_transport::handshake::HostIdentity;
use lervo_session_transport::token::create_private_directory;

use crate::core::{InterfaceCore, Provider};
use crate::projects::{AddedFolders, Projects};
use crate::refusals::Changes;
use crate::team::Team;
use crate::workspaces::{DEPLOY_SESSION, HISTORY_SESSION, STREAM_SESSION};

/// Items in the seeded conversation.
const HISTORY_ITEMS: u64 = 100_000;
const USAGE: &str = "usage: interface serve <state-dir> \
    [without-provider | with-team | without-projects | with-held-answer | refusing] | emit | echo";
/// The argument after the state directory that serves a core whose provider is missing.
const WITHOUT_PROVIDER: &str = "without-provider";
/// The argument after the state directory that serves a core with a team, for mention checks.
const WITH_TEAM: &str = "with-team";
/// The argument after the state directory that serves a core with no project yet.
const WITHOUT_PROJECTS: &str = "without-projects";
/// The argument after the state directory that serves a core whose conversation ends with a turn
/// whose answer a hook held.
const WITH_HELD_ANSWER: &str = "with-held-answer";
/// The argument after the state directory that serves a core that refuses every change.
const REFUSING: &str = "refusing";
/// The folder of the state directory that holds the folders such a core can add.
const FOLDERS: &str = "projects";

/// How the seeded conversation ends.
#[derive(Clone, Copy)]
enum Ending {
    /// With its last seeded item.
    Seeded,
    /// With a turn whose answer a hook held.
    HeldAnswer,
}

fn main() -> ExitCode {
    let mut arguments = std::env::args().skip(1);
    match (
        arguments.next().as_deref(),
        arguments.next(),
        arguments.next().as_deref(),
    ) {
        (Some("emit"), None, None) => providers::emit(),
        (Some("echo"), None, None) => providers::echo(),
        (Some("serve"), Some(root), serving) => match served(serving) {
            Some(core) if serving == Some(WITHOUT_PROJECTS) => {
                let root = PathBuf::from(root);
                match AddedFolders::made_in(root.join(FOLDERS)) {
                    Ok(folders) => serve(&Layout::at(root), core.adding(folders), Ending::Seeded),
                    Err(error) => {
                        eprintln!("interface: the folders could not be made: {error}");
                        ExitCode::FAILURE
                    }
                }
            }
            Some(core) if serving == Some(REFUSING) => {
                let layout = Layout::at(PathBuf::from(root));
                match failure_lines(&layout) {
                    Ok(()) => serve(&layout, core, Ending::Seeded),
                    Err(error) => {
                        eprintln!("interface: the failure lines could not be seeded: {error}");
                        ExitCode::FAILURE
                    }
                }
            }
            Some(core) => {
                let ending = match serving {
                    Some(WITH_HELD_ANSWER) => Ending::HeldAnswer,
                    _ => Ending::Seeded,
                };
                serve(&Layout::at(PathBuf::from(root)), core, ending)
            }
            None => usage(),
        },
        _ => usage(),
    }
}

fn usage() -> ExitCode {
    eprintln!("{USAGE}");
    ExitCode::from(2)
}

/// The core that `serving`, the argument after the state directory, names.
fn served(serving: Option<&str>) -> Option<InterfaceCore> {
    let (provider, team, projects) = match serving {
        None | Some(WITH_HELD_ANSWER) => (Provider::Present, Team::None, Projects::Two),
        Some(WITHOUT_PROVIDER) => (Provider::Missing, Team::None, Projects::Two),
        Some(WITH_TEAM) => (Provider::Present, Team::Hired, Projects::Two),
        Some(WITHOUT_PROJECTS) => (Provider::Present, Team::None, Projects::None),
        Some(REFUSING) => (Provider::Present, Team::Hired, Projects::Two),
        Some(_) => return None,
    };
    let changes = if serving == Some(REFUSING) {
        Changes::Refused
    } else {
        Changes::NotOffered
    };
    Some(InterfaceCore::new(provider, team, projects).offering(changes))
}

/// Seeds what a room could not do in one conversation and what failed in a turn in another.
fn failure_lines(layout: &Layout) -> Result<(), Box<dyn std::error::Error>> {
    create_private_directory(&layout.root)?;
    notices::seed(&layout.indexes.join(DEPLOY_SESSION), notices::of_a_room())?;
    notices::seed(&layout.indexes.join(STREAM_SESSION), notices::of_a_turn())
}

fn serve(layout: &Layout, core: InterfaceCore, ending: Ending) -> ExitCode {
    let history = layout.indexes.join(HISTORY_SESSION);
    let seeded = create_private_directory(&layout.root)
        .map_err(|error| error.to_string())
        .and_then(|()| {
            seed::conversation(&history, HISTORY_ITEMS).map_err(|error| error.to_string())
        })
        .and_then(|()| match ending {
            Ending::Seeded => Ok(()),
            Ending::HeldAnswer => held::turn(&history).map_err(|error| error.to_string()),
        });
    if let Err(error) = seeded {
        eprintln!("interface: the conversation could not be seeded: {error}");
        return ExitCode::FAILURE;
    }
    let Ok(runtime) = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
    else {
        return ExitCode::FAILURE;
    };
    let identity = HostIdentity {
        host_id: "host_interface".to_owned(),
        name: "lervo-session-host".to_owned(),
        version: env!("CARGO_PKG_VERSION").to_owned(),
    };
    match runtime.block_on(run(layout, core, identity, shutdown())) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("interface: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn shutdown() {
    use tokio::signal::unix::{SignalKind, signal};
    match signal(SignalKind::terminate()) {
        Ok(mut terminate) => {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = terminate.recv() => {}
            }
        }
        Err(_) => {
            let _ = tokio::signal::ctrl_c().await;
        }
    }
}
