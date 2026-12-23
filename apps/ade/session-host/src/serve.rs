//! The `serve` command: one session host per OS user.

use std::fs::{self, OpenOptions};
use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use lervo_session_protocol::codec::MessageCodec;
use lervo_session_transport::TransportError;
use lervo_session_transport::handshake::HostIdentity;
use lervo_session_transport::socket::bind;
use lervo_session_transport::token::{self, Token, create_private_directory};

use crate::carried_limit;
use crate::claims::Claims;
use crate::connection;
use crate::core_errors;
use crate::diagnostics::{Diagnostics, Field, LOG_FILE_BYTES};
use crate::host::{Host, Kept};
use crate::login_path::{self, LoginPath};
use crate::reports;
use crate::resident;
use crate::rooms::RoomWork;
use crate::successor::{Following, Successor};
use crate::turns::Turns;
use lervo_session_core::ports::{Core, Running};
use lervo_session_transport::paths::Layout;

/// The first wait after a failed accept, such as one refused for too many open files. Each
/// further failure doubles it up to `LAST_ACCEPT_RETRY`, so the loop never spins.
const FIRST_ACCEPT_RETRY: Duration = Duration::from_millis(10);
const LAST_ACCEPT_RETRY: Duration = Duration::from_secs(1);

/// Why the session host could not serve.
#[derive(Debug, thiserror::Error)]
pub enum ServeError {
    /// Another session host holds the lock. This is not a failure for the caller.
    #[error("session_host_already_running")]
    AlreadyRunning,
    #[error(transparent)]
    Transport(#[from] TransportError),
    #[error("session_host_io: {0}")]
    Io(#[from] std::io::Error),
}

/// How serving ended.
#[derive(Debug, PartialEq, Eq)]
pub enum Ended {
    /// `shutdown` completed.
    Shutdown,
    /// The installed executable at this path names another version, and nothing ran that ending
    /// would cut (`successor`); the caller starts it in this session host's place.
    HandedOver(PathBuf),
}

/// Serves until `shutdown` completes, as `run_following` does without following an executable.
pub async fn run<C: Core>(
    layout: &Layout,
    core: C,
    identity: HostIdentity,
    shutdown: impl Future<Output = ()>,
) -> Result<(), ServeError> {
    run_following(layout, core, identity, None, LoginPath::Given, shutdown)
        .await
        .map(drop)
}

/// Serves until `shutdown` completes or the session host hands over to the installed executable it
/// is `following`. Holds the lock, records whether it has the login `PATH`, writes a new token, and
/// binds the socket; at the end it removes
/// the socket and the token, and ends every session's provider with what it started before it
/// returns, which lets go of the lock.
pub async fn run_following<C: Core>(
    layout: &Layout,
    core: C,
    identity: HostIdentity,
    following: Option<Following>,
    login_path: LoginPath,
    shutdown: impl Future<Output = ()>,
) -> Result<Ended, ServeError> {
    create_private_directory(&layout.root)?;
    let lock_file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&layout.lock)?;
    let mut lock = fd_lock::RwLock::new(lock_file);
    let _held = lock.try_write().map_err(|_| ServeError::AlreadyRunning)?;
    // Only the lock holder records it, and before the socket answers, so a shell that reaches this
    // session host reads its own mark (pli_c4f02009).
    login_path::record(&layout.without_login_path, login_path)?;

    let connection_token = Token::generate()?;
    token::write(&layout.token, &connection_token)?;
    let listener = bind(&layout.socket).await?;
    let codec = MessageCodec::new().map_err(TransportError::from)?;
    std::fs::create_dir_all(&layout.indexes)?;
    create_private_directory(&layout.claims)?;
    let claims = Claims::new(layout.claims.clone());
    let claims = tokio::task::spawn_blocking(move || {
        claims.sweep();
        claims
    })
    .await
    .map_err(std::io::Error::other)?;
    let diagnostics = Diagnostics::open(layout.diagnostics.clone(), LOG_FILE_BYTES);
    diagnostics.record(
        "host.started",
        &[("pid", Field::Number(u64::from(std::process::id())))],
    );
    core.report_to(reports::into_log(diagnostics.clone()));
    core.errors_to(core_errors::into_log(layout.core_errors.clone()));
    let turns = layout.turns.clone();
    let (turns, unreadable) = tokio::task::spawn_blocking(move || Turns::open(turns))
        .await
        .map_err(std::io::Error::other)?;
    if unreadable {
        diagnostics.record("turns.unreadable", &[]);
    }
    let (successor, handed) = following
        .map(|following| Successor::new(following, identity.version.clone()))
        .unzip();
    let host = Arc::new(Host::new(
        core,
        codec,
        connection_token,
        identity,
        diagnostics.clone(),
        Kept {
            indexes: layout.indexes.clone(),
            claims,
            turns,
        },
    ));
    // Before any request, so the first resident process is asked to watch.
    let watch = host.watch.clone();
    host.core
        .report_changes(Box::new(move |change| watch.lists(change)));
    // Likewise for the turns it sends, and then the core is reached, so work goes on after a
    // restart with no window open.
    let work = host.room.work.clone();
    let running = Arc::downgrade(&host);
    host.core.report_calls(
        Box::new(move |call| {
            let _ = work.send(RoomWork::Call(call));
        }),
        Box::new(move || {
            let host = running.upgrade();
            host.map_or_else(Running::default, |host| host.running_turns())
        }),
    );
    host.core.wake();
    if let Some(delivered) = host.take_deliveries() {
        tokio::spawn(Arc::clone(&host).deliver_all(delivered));
    }
    tokio::spawn(carried_limit::follow(Arc::downgrade(&host)));
    tokio::spawn(resident::follow(Arc::downgrade(&host), successor));

    tokio::pin!(shutdown);
    // Never completes without a successor, or when the check that owns it ended with the host.
    let handover = async move {
        match handed {
            Some(handed) => match handed.await {
                Ok(executable) => executable,
                Err(_) => std::future::pending().await,
            },
            None => std::future::pending().await,
        }
    };
    tokio::pin!(handover);
    let ended;
    let mut next_connection = 0_u64;
    let mut retry = FIRST_ACCEPT_RETRY;
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let (stream, _) = match accepted {
                    Ok(accepted) => accepted,
                    Err(error) => {
                        let code = format!("{:?}", error.kind());
                        diagnostics.record("accept.failed", &[("code", Field::Code(&code))]);
                        tokio::time::sleep(retry).await;
                        retry = (retry * 2).min(LAST_ACCEPT_RETRY);
                        continue;
                    }
                };
                retry = FIRST_ACCEPT_RETRY;
                next_connection += 1;
                let (read, write) = stream.into_split();
                let host = Arc::clone(&host);
                let connection = next_connection;
                // A connection's end is its client's to observe: the client sees the closed socket
                // and reconnects. The diagnostics log keeps why it ended.
                let diagnostics = diagnostics.clone();
                diagnostics.record("connection.opened", &[("connection", Field::Number(connection))]);
                tokio::spawn(async move {
                    let ended = connection::serve(host, connection, read, write).await;
                    let code = ended.map_or_else(|error| transport_code(&error), |()| "closed".to_owned());
                    diagnostics.record(
                        "connection.ended",
                        &[("connection", Field::Number(connection)), ("code", Field::Code(&code))],
                    );
                });
            }
            () = &mut shutdown => {
                ended = Ended::Shutdown;
                break;
            }
            executable = &mut handover => {
                ended = Ended::HandedOver(executable);
                break;
            }
        }
    }
    // Gone first, so nobody reaches a session host that is ending. The lock stays held until its
    // sessions ended, so no other session host starts them meanwhile.
    drop(listener);
    let _ = fs::remove_file(&layout.socket);
    let _ = fs::remove_file(&layout.token);
    host.end_sessions().await;
    Ok(ended)
}

/// A stable code for why a connection ended, without the error's text.
fn transport_code(error: &TransportError) -> String {
    match error {
        TransportError::Io(error) => format!("transport_io:{:?}", error.kind()),
        TransportError::Frame(_) => "frame_invalid".to_owned(),
        TransportError::Codec(_) => "message_invalid".to_owned(),
        TransportError::Rejected(code) => format!("handshake_rejected:{code}"),
        other => other.to_string(),
    }
}
