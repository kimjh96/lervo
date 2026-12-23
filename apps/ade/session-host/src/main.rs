//! The `lervo-session-host` executable.

use std::path::Path;
use std::process::{ExitCode, Stdio};

use lervo_core_link::CoreLink;
use lervo_session_host::arguments::{Command, anew, in_place, parse};
use lervo_session_host::login_path::LoginPath;
use lervo_session_host::paths::Layout;
use lervo_session_host::serve::{Begin, Ended, ServeError, Start, run_following};
use lervo_session_host::successor::{Following, Replace, hand_over_format_line, version_line};
use lervo_session_transport::handshake::HostIdentity;

const USAGE: &str = "usage: lervo-session-host --version | --hand-over-format | serve [--state-dir <path>] [--lervo <path>] [--without-login-path] [--taking-over]";

fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    match parse(&arguments) {
        Command::Version => {
            println!("{}", version_line(&version()));
            ExitCode::SUCCESS
        }
        Command::HandOverFormat => {
            println!("{}", hand_over_format_line());
            ExitCode::SUCCESS
        }
        Command::Usage => {
            eprintln!("{USAGE}");
            ExitCode::from(2)
        }
        Command::Serve {
            state_dir,
            lervo,
            login_path,
            begin,
        } => serve(state_dir, lervo, (login_path, begin), &arguments),
    }
}

/// The version with this build as semver build metadata, which an older interface's version check
/// ignores, so a newer session host still reaches it.
fn version() -> String {
    format!(
        "{}+{}",
        env!("CARGO_PKG_VERSION"),
        env!("LERVO_SESSION_HOST_BUILD")
    )
}

fn serve(
    state_dir: Option<std::path::PathBuf>,
    lervo: Option<String>,
    (login_path, begin): (LoginPath, Begin),
    arguments: &[String],
) -> ExitCode {
    let Some(mut layout) = state_dir.map(Layout::at).or_else(Layout::for_user) else {
        eprintln!("lervo-session-host: no state directory for this user");
        return ExitCode::FAILURE;
    };
    // Every session host of the user claims provider sessions in one place, so one that serves
    // from another state directory still refuses a session the user's own runs.
    if let Some(claims) = Layout::shared_claims() {
        layout.claims = claims;
    }
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("lervo-session-host: {error}");
            return ExitCode::FAILURE;
        }
    };
    let identity = HostIdentity {
        host_id: "host_local".to_owned(),
        name: "lervo-session-host".to_owned(),
        version: version(),
    };
    let core_arguments = ["application", "serve", "--stdio"]
        .map(str::to_owned)
        .to_vec();
    let core = match CoreLink::new(lervo.unwrap_or_else(|| "lervo".to_owned()), core_arguments) {
        Ok(core) => core,
        Err(error) => {
            eprintln!("lervo-session-host: {error}");
            return ExitCode::FAILURE;
        }
    };
    // The file this one started from, which an install replaces.
    let following = std::env::current_exe().ok().map(Following::at);
    #[cfg(unix)]
    let following = following.map(|following| following.replaced_by(replacing(arguments)));
    let result = runtime.block_on(run_following(
        &layout,
        core,
        identity,
        Start {
            following,
            login_path,
            begin,
        },
        shutdown_signal(),
    ));
    match result {
        Ok(Ended::HandedOver(executable)) => hand_over(&executable, &anew(arguments)),
        Ok(Ended::Shutdown) | Err(ServeError::AlreadyRunning) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("lervo-session-host: {error}");
            ExitCode::FAILURE
        }
    }
}

/// Lets the installed session host take over inside this process, with the same arguments.
#[cfg(unix)]
fn replacing(arguments: &[String]) -> Replace {
    let arguments = in_place(arguments);
    Box::new(move |executable| {
        let mut command = std::process::Command::new(executable);
        std::os::unix::process::CommandExt::exec(command.args(&arguments))
    })
}

/// Starts the installed session host in this one's place with the same arguments, detached in its
/// own process group as the shell starts one. This one let go of the lock already, so it takes
/// it. Should it not start, the next connection starts the shell's own.
fn hand_over(executable: &Path, arguments: &[String]) -> ExitCode {
    let mut command = std::process::Command::new(executable);
    command
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    match command.spawn() {
        Ok(_) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("lervo-session-host: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = terminate.recv() => {}
                _ = tokio::signal::ctrl_c() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
