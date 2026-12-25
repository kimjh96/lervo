//! A session host with a scripted core, so the real shell and webview run without the Lervo core
//! or a provider: the interface harness scenarios and visual checks (ADE performance,
//! "Measurement").
//!
//! `cargo run --release -p lervo-session-host --example interface -- serve <state-dir>` seeds a
//! native conversation of 100,000 items and serves until SIGINT or SIGTERM. The shell reaches it
//! with `LERVO_SESSION_HOST_DIR=<state-dir>`. Served `without-provider` after the state directory,
//! it refuses every open with `provider_cli_unavailable`; served `with-team`, it lists two agents
//! and the roles it can hire, so the reply card's `@` offers the agents and the hire menu opens.
//! The scripted core lists four workspaces:
//!
//! - `wks_history`, a native conversation over the seeded items;
//! - `wks_stream`, a native conversation whose provider streams timestamped deltas after each
//!   reply;
//! - `wks_echo`, a CLI conversation whose provider echoes what is typed;
//! - `wks_deploy`, an empty native conversation in a second repository.
//!
//! The providers are this example itself: `emit` streams, and `echo` answers each reply with
//! itself, or slowly until stopped for a reply that starts with `slow`.

mod core;
mod decoder;
mod providers;
mod seed;
mod team;

use std::path::PathBuf;
use std::process::ExitCode;

use lervo_session_host::paths::Layout;
use lervo_session_host::serve::run;
use lervo_session_transport::handshake::HostIdentity;
use lervo_session_transport::token::create_private_directory;

use crate::core::{HISTORY_SESSION, InterfaceCore, Provider};
use crate::team::Team;

/// Items in the seeded conversation.
const HISTORY_ITEMS: u64 = 100_000;
const USAGE: &str =
    "usage: interface serve <state-dir> [without-provider | with-team] | emit | echo";
/// The argument after the state directory that serves a core whose provider is missing.
const WITHOUT_PROVIDER: &str = "without-provider";
/// The argument after the state directory that serves a core with a team, for mention checks.
const WITH_TEAM: &str = "with-team";

fn main() -> ExitCode {
    let mut arguments = std::env::args().skip(1);
    match (
        arguments.next().as_deref(),
        arguments.next(),
        arguments.next().as_deref(),
    ) {
        (Some("emit"), None, None) => providers::emit(),
        (Some("echo"), None, None) => providers::echo(),
        (Some("serve"), Some(root), None) => {
            serve(PathBuf::from(root), Provider::Present, Team::None)
        }
        (Some("serve"), Some(root), Some(WITHOUT_PROVIDER)) => {
            serve(PathBuf::from(root), Provider::Missing, Team::None)
        }
        (Some("serve"), Some(root), Some(WITH_TEAM)) => {
            serve(PathBuf::from(root), Provider::Present, Team::Hired)
        }
        _ => {
            eprintln!("{USAGE}");
            ExitCode::from(2)
        }
    }
}

fn serve(root: PathBuf, provider: Provider, team: Team) -> ExitCode {
    let layout = Layout::at(root);
    let seeded = create_private_directory(&layout.root)
        .map_err(|error| error.to_string())
        .and_then(|()| {
            seed::conversation(&layout.indexes.join(HISTORY_SESSION), HISTORY_ITEMS)
                .map_err(|error| error.to_string())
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
    match runtime.block_on(run(
        &layout,
        InterfaceCore::new(provider, team),
        identity,
        shutdown(),
    )) {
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
