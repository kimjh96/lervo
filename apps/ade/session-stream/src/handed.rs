//! A running process that outlives the program that started it. A session host that replaces its
//! own program in place keeps its process number, so its children stay its children; what the new
//! program needs is the numbers of their pipes, and that those stay open across the replacement.

use std::fs::{File, OpenOptions};
use std::os::fd::{AsRawFd, OwnedFd, RawFd};
use std::sync::Arc;

use nix::errno::Errno;
use nix::fcntl::{FcntlArg, FdFlag, fcntl};
use nix::sys::signal::{Signal, kill};
use nix::sys::wait::{WaitPidFlag, WaitStatus, waitpid};
use nix::unistd::{Pid, close};
use serde::{Deserialize, Serialize};
use tokio::process::{ChildStdin, ChildStdout};
use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::Mutex;

use crate::{Exit, READ_BYTES, Running, StreamError, StreamInput, StreamProcess};

/// A running process as the next program finds it: only true inside the same process.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandedProcess {
    pid: u32,
    run: String,
    /// `None` once standard input was closed.
    input: Option<RawFd>,
    output: RawFd,
}

/// Whether the next program, and every program started from now on, inherits `descriptor`.
fn inherit(descriptor: RawFd, inherited: bool) -> std::io::Result<()> {
    let flags = if inherited {
        FdFlag::empty()
    } else {
        FdFlag::FD_CLOEXEC
    };
    fcntl(descriptor, FcntlArg::F_SETFD(flags))?;
    Ok(())
}

/// Takes over an inherited descriptor. The system opens it once more by its number, which shares
/// what it stands for, and the inherited number is closed, so that this is its only holder here.
fn take(descriptor: RawFd, options: &OpenOptions) -> std::io::Result<File> {
    let file = options.open(format!("/dev/fd/{descriptor}"));
    close(descriptor)?;
    file
}

impl StreamProcess {
    /// Lets the next program inherit the process. This value keeps it, so `keep` undoes it.
    pub async fn hand(&self) -> Result<HandedProcess, StreamError> {
        let pid = self.id().ok_or(StreamError::InputClosed)?;
        let input = self.stdin.0.lock().await.as_ref().map(AsRawFd::as_raw_fd);
        let output = self.stdout.as_raw_fd();
        for descriptor in input.into_iter().chain([output]) {
            inherit(descriptor, true)?;
        }
        Ok(HandedProcess {
            pid,
            run: self.run.clone(),
            input,
            output,
        })
    }

    /// Takes back what `hand` allowed: no program started from now on holds the pipes open.
    pub async fn keep(&self) -> Result<(), StreamError> {
        let input = self.stdin.0.lock().await.as_ref().map(AsRawFd::as_raw_fd);
        for descriptor in input.into_iter().chain([self.stdout.as_raw_fd()]) {
            inherit(descriptor, false)?;
        }
        Ok(())
    }

    /// Takes up a process the last program of this same process handed over. It is killed if this
    /// value drops, like one that was started here, and also if it cannot be taken up.
    pub fn adopt(handed: HandedProcess) -> Result<Self, StreamError> {
        let running = Running::Adopted(Adopted::new(handed.pid)?);
        let input = handed
            .input
            .map(|descriptor| take(descriptor, OpenOptions::new().write(true)))
            .transpose()?
            .map(|file| ChildStdin::from_std(OwnedFd::from(file).into()))
            .transpose()?;
        let output = take(handed.output, OpenOptions::new().read(true))?;
        Ok(Self {
            running,
            run: handed.run,
            stdin: StreamInput(Arc::new(Mutex::new(input))),
            stdout: ChildStdout::from_std(OwnedFd::from(output).into())?,
            buffer: vec![0_u8; READ_BYTES],
        })
    }
}

/// A child this program did not start itself.
pub(crate) struct Adopted {
    pid: Pid,
    exit: Option<Exit>,
}

impl Adopted {
    fn new(pid: u32) -> std::io::Result<Self> {
        let pid = i32::try_from(pid).map_err(std::io::Error::other)?;
        Ok(Self {
            pid: Pid::from_raw(pid),
            exit: None,
        })
    }

    pub(crate) fn id(&self) -> Option<u32> {
        let running = self.exit.is_none();
        running.then(|| self.pid.as_raw().unsigned_abs())
    }

    pub(crate) fn start_kill(&self) -> std::io::Result<()> {
        if self.exit.is_none() {
            kill(self.pid, Signal::SIGKILL)?;
        }
        Ok(())
    }

    /// Waits for the end. Dropping the wait loses nothing: the next one asks again.
    pub(crate) async fn wait(&mut self) -> std::io::Result<Exit> {
        // Listening starts before the first look, so an end between the two is not missed.
        let mut ended = signal(SignalKind::child())?;
        loop {
            if let Some(exit) = self.look()? {
                return Ok(exit);
            }
            ended.recv().await;
        }
    }

    fn look(&mut self) -> std::io::Result<Option<Exit>> {
        if self.exit.is_none() {
            self.exit = match waitpid(self.pid, Some(WaitPidFlag::WNOHANG)) {
                Ok(WaitStatus::Exited(_, code)) => Some(Exit {
                    success: code == 0,
                    code: Some(code),
                }),
                Ok(WaitStatus::Signaled(..)) => Some(Exit {
                    success: false,
                    code: None,
                }),
                Ok(_) | Err(Errno::EINTR) => None,
                Err(errno) => return Err(errno.into()),
            };
        }
        Ok(self.exit)
    }
}

impl Drop for Adopted {
    fn drop(&mut self) {
        if self.exit.is_none() && self.start_kill().is_ok() {
            // Collected beside, so that no ended child stays in the system's table.
            let pid = self.pid;
            std::thread::spawn(move || waitpid(pid, None));
        }
    }
}
