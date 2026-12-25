//! The `serve` command: one session host per OS user.

use std::fs::{self, File, OpenOptions};
use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use lervo_session_protocol::codec::MessageCodec;
use lervo_session_transport::TransportError;
use lervo_session_transport::handshake::HostIdentity;
use lervo_session_transport::socket::bind;
use lervo_session_transport::token::{self, Token, create_private_directory};

use crate::carried_limit;
use crate::claims::{Claims, LentClaim};
use crate::command_memory;
use crate::connection;
use crate::core_errors;
use crate::diagnostics::{Diagnostics, Field, LOG_FILE_BYTES, record_now};
use crate::host::{Host, Kept};
use crate::in_place::{Carried, InPlace, Record, RecordError, take_up};
use crate::login_path::{self, LoginPath};
use crate::reports;
use crate::resident;
use crate::rooms::RoomWork;
use crate::successor::{Following, Successor};
use crate::turns::Turns;
use lervo_session_core::ports::{Core, Running};
use lervo_session_stream::collect;
use lervo_session_stream::family::{Large, physical_memory};
use lervo_session_transport::paths::Layout;
use tokio::net::UnixListener;
use tokio::sync::oneshot;

/// The first wait after a failed accept, such as one refused for too many open files. Each
/// further failure doubles it up to `LAST_ACCEPT_RETRY`, so the loop never spins.
const FIRST_ACCEPT_RETRY: Duration = Duration::from_millis(10);
const LAST_ACCEPT_RETRY: Duration = Duration::from_secs(1);

/// How long the last program's core has to end once its input closed.
const CORE_END: Duration = Duration::from_secs(10);

/// Why the session host could not serve.
#[derive(Debug, thiserror::Error)]
pub enum ServeError {
    /// Another session host holds the lock. This is not a failure for the caller.
    #[error("session_host_already_running")]
    AlreadyRunning,
    /// The last program of this process left nothing this one can go on from.
    #[error(transparent)]
    TakeOver(RecordError),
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

/// How the session host begins.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Begin {
    /// In a process of its own.
    Anew,
    /// In the process of the last program, whose sessions run on (`in_place`).
    InPlace,
}

/// What the process that runs the session host decides.
pub struct Start {
    /// The installed executable to hand over to, when there is one.
    pub following: Option<Following>,
    pub login_path: LoginPath,
    pub begin: Begin,
}

/// Serves until `shutdown` completes, as `run_following` does without following an executable.
pub async fn run<C: Core>(
    layout: &Layout,
    core: C,
    identity: HostIdentity,
    shutdown: impl Future<Output = ()>,
) -> Result<(), ServeError> {
    let start = Start {
        following: None,
        login_path: LoginPath::Given,
        begin: Begin::Anew,
    };
    run_following(layout, core, identity, start, shutdown)
        .await
        .map(drop)
}

/// Serves until `shutdown` completes or the session host hands over to the installed executable it
/// is following. Holds the lock, records whether it has the login `PATH`, writes a new token, and
/// binds the socket; at the end it removes
/// the socket and the token, and ends every session's provider with what it started before it
/// returns, which lets go of the lock. A takeover in place never returns.
pub async fn run_following<C: Core>(
    layout: &Layout,
    core: C,
    identity: HostIdentity,
    start: Start,
    shutdown: impl Future<Output = ()>,
) -> Result<Ended, ServeError> {
    create_private_directory(&layout.root)?;
    let (lock_file, mut carried) = begin(layout, start.begin)?;
    // Shares the lock, so the next program of this process never lets go of it.
    let shared_lock = lock_file.try_clone()?;
    let mut lock = fd_lock::RwLock::new(lock_file);
    let _held = lock.try_write().map_err(|_| ServeError::AlreadyRunning)?;
    if start.begin == Begin::Anew {
        Record::discard(&layout.taking_over);
    }
    // Only the lock holder records it, and before the socket answers, so a shell that reaches this
    // session host reads its own mark (pli_c4f02009).
    login_path::record(&layout.without_login_path, start.login_path)?;

    let connection_token = Token::generate()?;
    token::write(&layout.token, &connection_token)?;
    let listener = bind(&layout.socket).await?;
    let codec = MessageCodec::new().map_err(TransportError::from)?;
    let diagnostics = Diagnostics::open(layout.diagnostics.clone(), LOG_FILE_BYTES);
    diagnostics.record(
        "host.started",
        &[("pid", Field::Number(u64::from(std::process::id())))],
    );
    let kept = keep(layout, std::mem::take(&mut carried.claims), &diagnostics).await?;
    core.report_to(reports::into_log(diagnostics.clone()));
    core.errors_to(core_errors::into_log(layout.core_errors.clone()));
    let mut following = start.following;
    let in_place = following
        .as_mut()
        .and_then(Following::take_replace)
        .map(|replace| InPlace::new(replace, layout.taking_over.clone(), shared_lock));
    let (successor, handed) = following
        .map(|following| Successor::new(following, identity.version.clone()))
        .unzip();
    let host = Arc::new(Host::new(
        core,
        codec,
        connection_token,
        identity,
        diagnostics,
        kept,
    ));
    go_on(&host, start.begin, carried).await;
    tokio::spawn(carried_limit::follow(Arc::downgrade(&host)));
    let memory = physical_memory();
    tokio::spawn(command_memory::follow(
        Arc::downgrade(&host),
        memory,
        Large::judge,
    ));
    let follow = tokio::spawn(resident::follow(Arc::downgrade(&host), successor, in_place));
    let ended = accept_until(&listener, &host, shutdown, handed).await;
    // Gone first, so nobody reaches a session host that is ending. The lock stays held until its
    // sessions ended, so no other session host starts them meanwhile.
    drop(listener);
    let _ = fs::remove_file(&layout.socket);
    let _ = fs::remove_file(&layout.token);
    // Before the sessions end, so none is asked to stand still for a takeover any more.
    follow.abort();
    let _ = follow.await;
    host.end_sessions().await;
    Ok(ended)
}

/// The file of the session host's lock, and what the last program of this process left.
fn begin(layout: &Layout, begin: Begin) -> Result<(File, Carried), ServeError> {
    if begin == Begin::Anew {
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&layout.lock)?;
        return Ok((lock, Carried::default()));
    }
    let taken = Record::take(&layout.taking_over)
        .and_then(|record| Ok((record.lock.take()?, record.carried)));
    taken.map_err(|error| {
        // Nobody reads what this program prints, and it ends now; its sessions end with it.
        let code = error.to_string();
        let fields = [("code", Field::Code(code.as_str()))];
        record_now(layout.diagnostics.clone(), "host.not_taken_over", &fields);
        ServeError::TakeOver(error)
    })
}

/// What the state directory keeps, with the claims the last program `lent` held again.
async fn keep(
    layout: &Layout,
    lent: Vec<LentClaim>,
    diagnostics: &Diagnostics,
) -> Result<Kept, ServeError> {
    fs::create_dir_all(&layout.indexes)?;
    create_private_directory(&layout.claims)?;
    let claims = Claims::new(layout.claims.clone());
    let (claims, lost) = tokio::task::spawn_blocking(move || {
        let lost = claims.adopt(lent);
        claims.sweep();
        (claims, lost)
    })
    .await
    .map_err(std::io::Error::other)?;
    for session in lost {
        diagnostics.record("claim.unavailable", &[("session", Field::Code(&session))]);
    }
    let turns = layout.turns.clone();
    let (turns, unreadable) = tokio::task::spawn_blocking(move || Turns::open(turns))
        .await
        .map_err(std::io::Error::other)?;
    if unreadable {
        diagnostics.record("turns.unreadable", &[]);
    }
    Ok(Kept {
        indexes: layout.indexes.clone(),
        claims,
        turns,
    })
}

/// Connects the host with its core and goes on with what the last program left.
async fn go_on<C: Core>(host: &Arc<Host<C>>, begin: Begin, carried: Carried) {
    // Before any request, so the first resident process is asked to watch.
    let watch = host.watch.clone();
    host.core
        .report_changes(Box::new(move |change| watch.lists(change)));
    // Likewise for the turns it sends, and then the core is reached, so work goes on after a
    // restart with no window open.
    let work = host.room.work.clone();
    let running = Arc::downgrade(host);
    host.core.report_calls(
        Box::new(move |call| {
            let _ = work.send(RoomWork::Call(call));
        }),
        Box::new(move || {
            let host = running.upgrade();
            host.map_or_else(Running::default, |host| host.running_turns())
        }),
    );
    for pid in carried.core {
        // Each on its own thread, since a core that still answers takes its time to end.
        std::thread::spawn(move || collect(pid, CORE_END));
    }
    host.next_channel
        .fetch_max(carried.next_channel, Ordering::Relaxed);
    // Before the core is reached, so it hears of every session that runs.
    let taken = take_up(host, carried.sessions).await;
    if begin == Begin::InPlace {
        let sessions = u64::try_from(taken.count()).unwrap_or(u64::MAX);
        host.diagnostics
            .record("host.taken_over", &[("sessions", Field::Number(sessions))]);
    }
    host.core.wake();
    taken.go_on(host).await;
    if let Some(delivered) = host.take_deliveries() {
        tokio::spawn(Arc::clone(host).deliver_all(delivered, carried.room));
    }
}

/// Serves every connection until `shutdown` completes or `handed` names the executable to start.
async fn accept_until<C: Core>(
    listener: &UnixListener,
    host: &Arc<Host<C>>,
    shutdown: impl Future<Output = ()>,
    handed: Option<oneshot::Receiver<PathBuf>>,
) -> Ended {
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
    let diagnostics = &host.diagnostics;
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
                let host = Arc::clone(host);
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
                return Ended::Shutdown;
            }
            executable = &mut handover => {
                return Ended::HandedOver(executable);
            }
        }
    }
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
