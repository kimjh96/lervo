//! The structured-stream process adapter (ADE convention, "Layers"). One external boundary: a
//! child process whose stdin and stdout carry the provider's structured stream.
//!
//! The adapter moves bytes only. Decoding the stream into conversation items belongs to the
//! provider adapters in the Lervo core, so this crate never branches on a provider.

mod collect;
pub mod family;
mod handed;
mod lent;
#[cfg(unix)]
mod replace;

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;

pub use collect::collect;
pub use handed::HandedProcess;
pub use lent::LentFile;
#[cfg(unix)]
pub use replace::replace_program;

const READ_BYTES: usize = 64 * 1024;

/// What to run.
#[derive(Clone, Debug)]
pub struct StreamCommand {
    pub program: String,
    pub arguments: Vec<String>,
    pub environment: Vec<(String, String)>,
    /// Variables of this process's environment the child must not inherit.
    pub environment_remove: Vec<String>,
    pub working_directory: PathBuf,
    /// Names this run and no other, in the environment of the process and all it starts.
    pub run: String,
}

/// Why the process failed.
#[derive(Debug, thiserror::Error)]
pub enum StreamError {
    #[error("stream_spawn_failed: {0}")]
    Spawn(std::io::Error),
    /// The working directory is not a directory. The system would report a missing directory as
    /// a missing program, so the adapter tells them apart before it starts the process.
    #[error("stream_working_directory_unavailable: {0}")]
    WorkingDirectoryUnavailable(PathBuf),
    #[error("stream_io: {0}")]
    Io(#[from] std::io::Error),
    #[error("stream_input_closed")]
    InputClosed,
}

/// How the process ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Exit {
    pub success: bool,
    pub code: Option<i32>,
}

/// The process's standard input, for whoever must write without the process itself, such as a
/// stop. Writes never mix: each is whole before the next starts.
#[derive(Clone)]
pub struct StreamInput(Arc<Mutex<Option<ChildStdin>>>);

impl StreamInput {
    /// Writes to standard input.
    pub async fn write(&self, bytes: &[u8]) -> Result<(), StreamError> {
        let mut stdin = self.0.lock().await;
        let stdin = stdin.as_mut().ok_or(StreamError::InputClosed)?;
        stdin.write_all(bytes).await?;
        stdin.flush().await?;
        Ok(())
    }
}

/// The process itself: started by this program, or by the one it replaced.
enum Running {
    Started(Child),
    #[cfg(unix)]
    Adopted(handed::Adopted),
}

/// A running provider process.
pub struct StreamProcess {
    running: Running,
    run: String,
    stdin: StreamInput,
    stdout: ChildStdout,
    buffer: Vec<u8>,
}

impl StreamProcess {
    /// Starts `command` with piped standard input and output. Standard error is discarded, so a
    /// provider that writes much there never blocks. The process is killed if this value drops.
    pub fn spawn(command: &StreamCommand) -> Result<Self, StreamError> {
        if !command.working_directory.is_dir() {
            return Err(StreamError::WorkingDirectoryUnavailable(
                command.working_directory.clone(),
            ));
        }
        let mut builder = Command::new(&command.program);
        for name in &command.environment_remove {
            builder.env_remove(name);
        }
        // A group of its own, so what it starts can be told from everything else.
        #[cfg(unix)]
        builder.process_group(0);
        let mut child = builder
            .args(&command.arguments)
            .envs(
                command
                    .environment
                    .iter()
                    .map(|(name, value)| (name, value)),
            )
            .env(family::RUN, &command.run)
            .current_dir(&command.working_directory)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(StreamError::Spawn)?;
        let stdin = StreamInput(Arc::new(Mutex::new(child.stdin.take())));
        let stdout = child.stdout.take().ok_or(StreamError::InputClosed)?;
        Ok(Self {
            running: Running::Started(child),
            run: command.run.clone(),
            stdin,
            stdout,
            buffer: vec![0_u8; READ_BYTES],
        })
    }

    /// The next chunk of standard output, or `None` at its end.
    pub async fn output(&mut self) -> Result<Option<Vec<u8>>, StreamError> {
        let read = self.stdout.read(&mut self.buffer).await?;
        Ok((read > 0).then(|| self.buffer[..read].to_vec()))
    }

    /// Writes to standard input.
    pub async fn input(&mut self, bytes: &[u8]) -> Result<(), StreamError> {
        self.stdin.write(bytes).await
    }

    /// The process's number, while it was not waited for.
    pub fn id(&self) -> Option<u32> {
        match &self.running {
            Running::Started(child) => child.id(),
            #[cfg(unix)]
            Running::Adopted(child) => child.id(),
        }
    }

    /// The process as the root of what it starts, while it was not waited for.
    pub fn root(&self) -> Option<family::Root> {
        let run = self.run.clone();
        self.id().map(|pid| family::Root { pid, run })
    }

    /// The standard input, to write to beside the process.
    pub fn writer(&self) -> StreamInput {
        self.stdin.clone()
    }

    /// Closes standard input, which tells the provider that no more input follows.
    pub async fn close_input(&mut self) {
        *self.stdin.0.lock().await = None;
    }

    /// Asks the process to end, with SIGTERM on Unix, so it can run its own shutdown, such as a
    /// provider's session-end hook. Elsewhere, or once it has exited, it ends the process at once.
    pub fn terminate(&mut self) -> Result<(), StreamError> {
        #[cfg(unix)]
        if let Some(id) = self.id() {
            let pid = i32::try_from(id)
                .map_err(|_| StreamError::Io(std::io::Error::other("process id out of range")))?;
            return nix::sys::signal::kill(
                nix::unistd::Pid::from_raw(pid),
                nix::sys::signal::Signal::SIGTERM,
            )
            .map_err(|errno| StreamError::Io(std::io::Error::from(errno)));
        }
        self.start_kill()
    }

    /// Stops the process.
    pub async fn kill(&mut self) -> Result<(), StreamError> {
        self.start_kill()?;
        self.wait().await?;
        Ok(())
    }

    fn start_kill(&mut self) -> Result<(), StreamError> {
        match &mut self.running {
            Running::Started(child) => child.start_kill()?,
            #[cfg(unix)]
            Running::Adopted(child) => child.start_kill()?,
        }
        Ok(())
    }

    /// Waits for the process to end.
    pub async fn wait(&mut self) -> Result<Exit, StreamError> {
        match &mut self.running {
            Running::Started(child) => {
                let status = child.wait().await?;
                Ok(Exit {
                    success: status.success(),
                    code: status.code(),
                })
            }
            #[cfg(unix)]
            Running::Adopted(child) => Ok(child.wait().await?),
        }
    }
}
