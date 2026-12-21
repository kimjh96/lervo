//! The shell's link to the session host: it connects, starting the session host through
//! `host_program` when none answers or replacing one that started without the login `PATH`, runs
//! the handshake, and relays frames between the socket and
//! the interface (ADR-0613, "The session host owns processes, and the UI only presents").
//!
//! Control messages reach the interface as JSON after the protocol codec validated them, so the
//! interface never parses MessagePack and never sees an unvalidated message. The ADE offers no
//! terminal (ADR-0617), so a terminal frame ends the connection.

use std::time::Duration;

use lervo_session_protocol::codec::MessageCodec;
use lervo_session_protocol::{ClientMessage, HostMessage};
use lervo_session_transport::TransportError;
use lervo_session_transport::client::{ClientIdentity, hello};
use lervo_session_transport::framed::{FrameReader, FrameWriter, Incoming};
use lervo_session_transport::paths::Layout;
use lervo_session_transport::socket::{self, Stream};
use lervo_session_transport::token;
use tokio::sync::mpsc;

use crate::host_program::HostProgram;

const CONNECT_ATTEMPTS: u32 = 50;
const CONNECT_INTERVAL: Duration = Duration::from_millis(100);
/// How long the shell waits for a session host that is ending before it starts the next one. A
/// session host ends its sessions before it lets go of its lock, which takes up to 10 seconds
/// (core link, "What a provider started, when its session ends").
const LONGEST_ENDING: Duration = Duration::from_secs(15);
const OUTGOING_QUEUE: usize = 256;

/// What the interface sends.
pub enum Outgoing {
    Control(ClientMessage),
}

/// What the interface receives. When `run` returns, the connection ended, and the interface
/// reconnects, which starts the session host again.
pub enum Event {
    /// The handshake completed; it comes before any control message.
    Identified(HostFacts),
    Control(HostMessage),
}

/// What the shell learned about the session host it reached.
pub struct HostFacts {
    /// The version the session host's `welcome` names.
    pub version: String,
    /// The session host's process, as the socket reports its peer. The socket's directory is
    /// owner-only, so the peer is a process of the same user.
    pub process: Option<i32>,
}

/// Connects to the session host, starting it if needed, and relays until the connection ends.
pub async fn run(
    program: HostProgram,
    layout: Layout,
    identity: ClientIdentity,
    mut outgoing: mpsc::Receiver<Outgoing>,
    events: impl Fn(Event) + Send + 'static,
) -> Result<(), TransportError> {
    let stream = connect(&program, &layout).await?;
    let process = peer_process(&stream);
    let codec = MessageCodec::new()?;
    let (read, write) = stream.into_split();
    let (mut reader, mut writer) = (FrameReader::new(read), FrameWriter::new(write));
    let token = token::read(&layout.token)?;
    let welcome = hello(&mut reader, &mut writer, &codec, &token, &identity).await?;
    events(Event::Identified(HostFacts {
        version: String::from(welcome.host.version),
        process,
    }));

    let writing = tokio::spawn(async move {
        while let Some(item) = outgoing.recv().await {
            let written = match item {
                Outgoing::Control(message) => writer.control(&message).await,
            };
            if written.is_err() {
                break;
            }
        }
    });
    let result = loop {
        match reader.next().await {
            Ok(Some(Incoming::Control(payload))) => match codec.decode_host(&payload) {
                Ok(message) => events(Event::Control(message)),
                Err(error) => break Err(TransportError::from(error)),
            },
            Ok(Some(Incoming::Terminal { .. })) => break Err(TransportError::UnexpectedMessage),
            Ok(None) => break Ok(()),
            Err(error) => break Err(error),
        }
    };
    writing.abort();
    result
}

/// The process at the other end of `stream`, as the socket reports it.
fn peer_process(stream: &Stream) -> Option<i32> {
    stream.peer_cred().ok().and_then(|peer| peer.pid())
}

/// The connected socket, after starting the session host when nothing answers.
async fn connect(program: &HostProgram, layout: &Layout) -> Result<Stream, TransportError> {
    if let Ok(stream) = socket::connect(&layout.socket).await {
        let process = peer_process(&stream);
        if !program
            .replace_without_login_path(process, &layout.without_login_path)
            .await
        {
            return Ok(stream);
        }
    }
    // One that is ending removed its socket and still holds its lock, so the session host started
    // meanwhile would find the lock held and exit, and nothing would answer.
    wait_while_ending(&layout.lock, LONGEST_ENDING).await;
    program.start().await?;
    for _ in 0..CONNECT_ATTEMPTS {
        tokio::time::sleep(CONNECT_INTERVAL).await;
        if layout.token.exists()
            && let Ok(stream) = socket::connect(&layout.socket).await
        {
            return Ok(stream);
        }
    }
    Err(TransportError::Closed)
}

/// Waits, at most `longest`, while a session host holds the lock at `lock`.
async fn wait_while_ending(lock: &std::path::Path, longest: Duration) {
    let until = tokio::time::Instant::now() + longest;
    while held(lock) && tokio::time::Instant::now() < until {
        tokio::time::sleep(CONNECT_INTERVAL).await;
    }
}

/// Whether a session host holds the lock at `lock`. Taking it for a moment starts nothing: only
/// the shell starts a session host, and not while it asks.
fn held(lock: &std::path::Path) -> bool {
    let Ok(file) = std::fs::OpenOptions::new().write(true).open(lock) else {
        return false;
    };
    let mut lock = fd_lock::RwLock::new(file);
    lock.try_write().is_err()
}

/// A sender the interface's commands use, replaced on each connection.
pub fn outgoing_queue() -> (mpsc::Sender<Outgoing>, mpsc::Receiver<Outgoing>) {
    mpsc::channel(OUTGOING_QUEUE)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{connect, held, peer_process, wait_while_ending};
    use crate::host_program::{HostProgram, terminate};
    use crate::login_path::LoginPath;
    use lervo_session_transport::paths::Layout;

    #[test]
    fn waits_for_a_session_host_that_is_ending_before_it_starts_one() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("session-host.lock");
        assert!(!held(&path), "no session host ever ran");
        let file = std::fs::File::create(&path)?;
        let (locked, taken) = std::sync::mpsc::channel();
        // It lets go of its lock once its sessions ended.
        let releasing = std::thread::spawn(move || {
            let mut ending = fd_lock::RwLock::new(file);
            let guard = ending.try_write();
            let _ = locked.send(guard.is_ok());
            std::thread::sleep(Duration::from_millis(400));
            drop(guard);
        });
        assert_eq!(taken.recv().ok(), Some(true));
        assert!(held(&path));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()?;
        let started = std::time::Instant::now();
        runtime.block_on(wait_while_ending(&path, Duration::from_secs(5)));
        let waited = started.elapsed();
        releasing.join().ok();
        assert!(waited >= Duration::from_millis(300), "{waited:?}");
        assert!(waited < Duration::from_secs(2), "{waited:?}");
        assert!(!held(&path));
        Ok(())
    }

    #[test]
    fn waits_no_longer_than_it_may_for_a_session_host_that_never_ends() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("session-host.lock");
        let mut ending = fd_lock::RwLock::new(std::fs::File::create(&path)?);
        let _guard = ending.try_write()?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()?;
        let started = std::time::Instant::now();
        runtime.block_on(wait_while_ending(&path, Duration::from_millis(300)));
        assert!(started.elapsed() < Duration::from_secs(1));
        Ok(())
    }

    fn found() -> Option<String> {
        Some("/found/bin:/usr/bin:/bin".to_owned())
    }

    fn missed() -> Option<String> {
        None
    }

    /// A stand-in session host at `layout`: it writes the token and listens on the socket, and
    /// writes its arguments to `ran` when it runs as the shell's start.
    #[cfg(unix)]
    fn stand_in(layout: &Layout, ran: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
        use std::os::unix::fs::PermissionsExt;
        let executable = layout.root.join("session-host");
        std::fs::write(
            &executable,
            format!(
                "#!/bin/sh\nprintf '%s' \"$*\" > '{ran}'\nexec /usr/bin/perl -MSocket -MIO::Socket::UNIX -e 'unlink $ARGV[0]; my $s = IO::Socket::UNIX->new(Type => SOCK_STREAM, Local => $ARGV[0], Listen => 5) or die; open(my $t, \">\", $ARGV[1]) or die; close $t; sleep 30' '{socket}' '{token}'\n",
                ran = ran.display(),
                socket = layout.socket.display(),
                token = layout.token.display(),
            ),
        )?;
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700))?;
        Ok(executable)
    }

    /// A marked session host that answers at `layout`, started as `executable` would start one.
    #[cfg(unix)]
    fn marked_host(
        layout: &Layout,
        executable: &std::path::Path,
    ) -> std::io::Result<std::process::Child> {
        std::fs::write(&layout.without_login_path, b"")?;
        let host = std::process::Command::new(executable)
            .arg("serve")
            .spawn()?;
        for _ in 0..200 {
            if std::os::unix::net::UnixStream::connect(&layout.socket).is_ok() {
                return Ok(host);
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        Err(std::io::Error::other("the stand-in never answered"))
    }

    /// A shell that reaches a marked session host once the login shell answers ends it and starts
    /// one with the login `PATH` in its place (pli_c4f02009).
    #[cfg(unix)]
    #[test]
    fn replaces_a_marked_session_host_it_reaches_once_the_login_shell_answers()
    -> std::io::Result<()> {
        use std::os::unix::process::ExitStatusExt;
        let directory = tempfile::tempdir()?;
        let layout = Layout::at(directory.path());
        let ran = directory.path().join("ran");
        let executable = stand_in(&layout, &ran)?;
        let mut old = marked_host(&layout, &executable)?;
        std::fs::remove_file(&ran)?;
        let program = HostProgram {
            executable,
            path: LoginPath::asking(found),
        };

        let stream = tauri::async_runtime::block_on(connect(&program, &layout))
            .map_err(std::io::Error::other)?;
        assert_eq!(old.wait()?.signal(), Some(15), "the marked one ended");
        assert_eq!(
            std::fs::read_to_string(&ran)?,
            "serve",
            "started with the PATH"
        );
        let new = peer_process(&stream);
        assert_ne!(new, i32::try_from(old.id()).ok());
        if let Some(new) = new {
            terminate(new)?;
        }
        Ok(())
    }

    /// While the login shell still misses, a replacement would be no better, so the marked session
    /// host answers.
    #[cfg(unix)]
    #[test]
    fn keeps_a_marked_session_host_it_reaches_while_the_login_shell_misses() -> std::io::Result<()>
    {
        let directory = tempfile::tempdir()?;
        let layout = Layout::at(directory.path());
        let ran = directory.path().join("ran");
        let executable = stand_in(&layout, &ran)?;
        let mut old = marked_host(&layout, &executable)?;
        let program = HostProgram {
            executable,
            path: LoginPath::asking(missed),
        };

        let stream = tauri::async_runtime::block_on(connect(&program, &layout))
            .map_err(std::io::Error::other)?;
        assert_eq!(peer_process(&stream), i32::try_from(old.id()).ok());
        assert!(old.try_wait()?.is_none(), "kept");
        old.kill()?;
        old.wait()?;
        Ok(())
    }

    #[test]
    fn the_socket_names_the_process_at_its_other_end() -> std::io::Result<()> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_io()
            .build()?;
        runtime.block_on(async {
            let (ours, _theirs) = tokio::net::UnixStream::pair()?;
            let own = i32::try_from(std::process::id()).ok();
            assert_eq!(peer_process(&ours), own);
            Ok(())
        })
    }
}
