//! How the shell finds and starts the session host. The session host outlives the window, so the
//! shell starts it detached and never supervises it after that.
//!
//! The session host finds `lervo` and the provider CLIs on the login shell's `PATH`. When the shell
//! cannot learn it in time, it still starts the session host and says so, the session host marks
//! itself once it holds the lock, and the next shell that reaches a marked session host replaces it
//! once the login shell answers (pli_c4f02009).

use std::path::{Path, PathBuf};
use std::process::Stdio;

use lervo_session_transport::TransportError;

use crate::login_path::LoginPath;

/// The session host's flag for a start without the login shell's `PATH`.
const WITHOUT_LOGIN_PATH: &str = "--without-login-path";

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
    pub async fn start(&self) -> Result<(), TransportError> {
        let path = self.login_path().await;
        spawn(&self.executable, path).map_err(TransportError::Io)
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

/// Starts `executable serve` detached with `path` as its `PATH`, or with `--without-login-path`
/// when there is none, so the session host that wins the lock marks itself.
fn spawn(executable: &Path, path: Option<String>) -> std::io::Result<()> {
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
    match path {
        Some(path) => command.env("PATH", path),
        None => command.arg(WITHOUT_LOGIN_PATH),
    };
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
    use std::path::Path;
    use std::time::Duration;

    use super::{HostProgram, replaces, spawn, terminate};
    use crate::login_path::LoginPath;

    fn found() -> Option<String> {
        Some("/found/bin:/usr/bin:/bin".to_owned())
    }

    fn missed() -> Option<String> {
        None
    }

    /// An executable that writes its arguments and `PATH` to `ran` beside it, and the file it
    /// writes.
    #[cfg(unix)]
    fn recording(directory: &Path) -> std::io::Result<(std::path::PathBuf, std::path::PathBuf)> {
        use std::os::unix::fs::PermissionsExt;
        let executable = directory.join("session-host");
        let ran = directory.join("ran");
        std::fs::write(
            &executable,
            format!(
                "#!/bin/sh\nprintf '%s|%s' \"$*\" \"$PATH\" > '{}.part'\nmv '{0}.part' '{0}'\n",
                ran.display()
            ),
        )?;
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700))?;
        Ok((executable, ran))
    }

    /// What `recording` wrote once it ran.
    fn ran(ran: &Path) -> String {
        for _ in 0..200 {
            if let Ok(text) = std::fs::read_to_string(ran) {
                return text;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("the session host never ran");
    }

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
    fn says_when_it_starts_the_session_host_without_the_login_path() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let (executable, written) = recording(directory.path())?;
        spawn(&executable, Some("/found/bin:/usr/bin:/bin".to_owned()))?;
        assert_eq!(ran(&written), "serve|/found/bin:/usr/bin:/bin");
        std::fs::remove_file(&written)?;
        spawn(&executable, None)?;
        assert!(ran(&written).starts_with("serve --without-login-path|"));
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn starts_the_session_host_with_the_path_the_login_shell_gave() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let (executable, written) = recording(directory.path())?;
        let program = HostProgram {
            executable: executable.clone(),
            path: LoginPath::asking(found),
        };
        tauri::async_runtime::block_on(program.start()).map_err(std::io::Error::other)?;
        assert_eq!(ran(&written), "serve|/found/bin:/usr/bin:/bin");
        std::fs::remove_file(&written)?;
        let program = HostProgram {
            executable,
            path: LoginPath::asking(missed),
        };
        tauri::async_runtime::block_on(program.start()).map_err(std::io::Error::other)?;
        assert!(ran(&written).starts_with("serve --without-login-path|"));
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

    /// The replacement asks the login shell itself: a marked session host stays while the shell
    /// still misses, and ends once it answers.
    #[cfg(unix)]
    #[test]
    fn keeps_a_marked_session_host_while_the_login_shell_misses() -> std::io::Result<()> {
        use std::os::unix::process::ExitStatusExt;
        let directory = tempfile::tempdir()?;
        let mark = directory.path().join("session-host.no-login-path");
        std::fs::write(&mark, b"")?;
        let mut host = std::process::Command::new("sleep").arg("30").spawn()?;
        let process = i32::try_from(host.id()).ok();
        let program = |ask| HostProgram {
            executable: directory.path().join("unused"),
            path: LoginPath::asking(ask),
        };

        let kept = tauri::async_runtime::block_on(
            program(missed).replace_without_login_path(process, &mark),
        );
        assert!(!kept);
        assert!(host.try_wait()?.is_none(), "no PATH to give: kept");

        let replaced = tauri::async_runtime::block_on(
            program(found).replace_without_login_path(process, &mark),
        );
        assert!(replaced);
        assert_eq!(host.wait()?.signal(), Some(15));
        Ok(())
    }
}
