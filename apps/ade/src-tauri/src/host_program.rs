//! How the shell finds and starts the session host. The session host outlives the window, so the
//! shell starts it detached and never supervises it after that.
//!
//! The session host finds `lervo` and the provider CLIs on the login shell's `PATH`. When the shell
//! cannot learn it in time, it still starts the session host and marks it, and the next shell that
//! reaches a marked session host replaces it once the login shell answers (pli_c4f02009).

use std::path::{Path, PathBuf};
use std::process::Stdio;

use lervo_session_transport::TransportError;

use crate::login_path::LoginPath;

/// How to start the session host.
#[derive(Clone)]
pub struct HostProgram {
    pub executable: PathBuf,
    pub path: LoginPath,
}

impl HostProgram {
    /// `LERVO_SESSION_HOST`, or `lervo-session-host` beside the shell's own executable.
    pub fn locate(path: LoginPath) -> Option<Self> {
        let executable = std::env::var_os("LERVO_SESSION_HOST")
            .map(PathBuf::from)
            .or_else(|| {
                let shell = std::env::current_exe().ok()?;
                Some(shell.parent()?.join("lervo-session-host"))
            })?;
        Some(Self { executable, path })
    }

    /// Starts the session host detached from the shell, so it outlives the window. A second
    /// session host finds the lock held and exits at once, so starting one is always safe.
    /// `mark` records whether it started without the login shell's `PATH`.
    pub async fn start(&self, mark: &Path) -> Result<(), TransportError> {
        let path = self.login_path().await;
        spawn(&self.executable, path, mark).map_err(TransportError::Io)
    }

    /// Ends the session host `process` when `mark` says it started without the login shell's
    /// `PATH` and the shell now has it, so the next start gives it one. Returns whether it ended
    /// it. Without a `PATH` to give, a replacement would be no better, so it stays.
    pub async fn replace_without_login_path(&self, process: Option<i32>, mark: &Path) -> bool {
        if !mark.exists() {
            return false;
        }
        let path = self.login_path().await;
        let replaced = replaces(mark, process, path.as_deref());
        if replaced {
            eprintln!("lervo: ending the session host that started without the login PATH");
        }
        replaced
    }

    async fn login_path(&self) -> Option<String> {
        let login = self.path.clone();
        tauri::async_runtime::spawn_blocking(move || login.wait())
            .await
            .ok()
            .flatten()
    }
}

/// Starts `executable serve` detached with `path` as its `PATH`, after `mark` says whether it has
/// one. The mark comes first, so a session host never runs without the login `PATH` unmarked.
fn spawn(executable: &Path, path: Option<String>, mark: &Path) -> std::io::Result<()> {
    match &path {
        Some(_) => match std::fs::remove_file(mark) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
            _ => {}
        },
        None => std::fs::write(mark, b"")?,
    }
    let mut command = std::process::Command::new(executable);
    command
        .arg("serve")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Its own process group, so nothing that signals the shell's group, such as a terminal
    // that started the shell, ends the session host with it.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    if let Some(path) = path {
        command.env("PATH", path);
    }
    command.spawn().map(drop)
}

/// Ends `process` when `mark` is present and the shell has a `path` to start its replacement with.
fn replaces(mark: &Path, process: Option<i32>, path: Option<&str>) -> bool {
    let Some(process) = process else {
        return false;
    };
    mark.exists() && path.is_some() && terminate(process).is_ok()
}

/// Asks a running session host to end with SIGTERM, so it ends its sessions' providers as on any
/// shutdown and removes its socket. The next connection then starts the session host beside the
/// shell. `process` must name one process: zero and negative IDs would signal process groups.
pub fn terminate(process: i32) -> std::io::Result<()> {
    if process <= 1 || u32::try_from(process).ok() == Some(std::process::id()) {
        return Err(std::io::Error::from(std::io::ErrorKind::InvalidInput));
    }
    #[cfg(unix)]
    return nix::sys::signal::kill(
        nix::unistd::Pid::from_raw(process),
        nix::sys::signal::Signal::SIGTERM,
    )
    .map_err(std::io::Error::from);
    #[cfg(not(unix))]
    Err(std::io::Error::from(std::io::ErrorKind::Unsupported))
}

#[cfg(test)]
mod tests {
    use super::{replaces, spawn, terminate};

    #[test]
    fn refuses_process_groups_and_itself() {
        for process in [-1, 0, 1] {
            assert!(terminate(process).is_err());
        }
        let own = i32::try_from(std::process::id()).unwrap_or(0);
        assert!(terminate(own).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn ends_a_process_with_sigterm() -> std::io::Result<()> {
        use std::os::unix::process::ExitStatusExt;
        let mut child = std::process::Command::new("sleep").arg("30").spawn()?;
        let process = i32::try_from(child.id()).map_err(std::io::Error::other)?;
        terminate(process)?;
        assert_eq!(child.wait()?.signal(), Some(15));
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn marks_a_session_host_started_without_the_login_path_and_clears_it_after()
    -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let mark = directory.path().join("session-host.no-login-path");
        let executable = std::path::Path::new("/usr/bin/true");
        spawn(executable, None, &mark)?;
        assert!(mark.exists(), "started without the login PATH");
        spawn(executable, Some("/usr/bin:/bin".to_owned()), &mark)?;
        assert!(!mark.exists(), "started with it");
        spawn(executable, Some("/usr/bin:/bin".to_owned()), &mark)?;
        assert!(!mark.exists());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn replaces_a_marked_session_host_once_the_login_path_is_known() -> std::io::Result<()> {
        use std::os::unix::process::ExitStatusExt;
        let directory = tempfile::tempdir()?;
        let mark = directory.path().join("session-host.no-login-path");
        let mut host = std::process::Command::new("sleep").arg("30").spawn()?;
        let process = i32::try_from(host.id()).ok();

        assert!(
            !replaces(&mark, process, Some("/found/bin")),
            "unmarked: kept"
        );
        std::fs::write(&mark, b"")?;
        assert!(!replaces(&mark, process, None), "no PATH to give: kept");
        assert!(
            !replaces(&mark, None, Some("/found/bin")),
            "no process known: kept"
        );
        assert!(
            host.try_wait()?.is_none(),
            "every kept case left it running"
        );

        assert!(replaces(&mark, process, Some("/found/bin")));
        assert_eq!(host.wait()?.signal(), Some(15));
        Ok(())
    }
}
