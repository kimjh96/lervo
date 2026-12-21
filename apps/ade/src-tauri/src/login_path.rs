//! The user's shell `PATH`. An application opened from the Dock or a launcher inherits a minimal
//! `PATH`, so the session host would not find `lervo` or the provider CLIs without it.
//!
//! The shell runs as an interactive login shell, as editors resolve the shell environment. Many
//! people add `~/.local/bin`, where Lervo's CLI installs, and node managers such as nvm in the
//! interactive startup file (`~/.zshrc`, `~/.bashrc`), which a non-interactive login shell skips.

use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// How long one question to the shell may take. Right after a boot the interactive startup files
/// run with cold caches: on 2026-12-21 the shell missed the earlier 3 seconds, and the session host
/// started without `PATH` could not find `lervo` (pli_c4f02009). Only starting the session host
/// waits for it; the window never does.
const DEADLINE: Duration = Duration::from_secs(15);
const MARKER: &str = "__LERVO_PATH__";

/// The login shell's `PATH`, resolved on its own thread from startup, so the window never waits
/// for the shell. Only starting the session host needs it, and only then does anything wait. A
/// found `PATH` is kept; a miss is not, so the next start asks the shell again.
#[derive(Clone)]
pub struct LoginPath {
    lookup: Arc<Mutex<Lookup>>,
    ask: fn() -> Option<String>,
}

enum Lookup {
    Asking(JoinHandle<Option<String>>),
    Found(String),
    Missed,
}

impl LoginPath {
    /// Starts resolving the `PATH` in the background.
    pub fn resolve() -> Self {
        Self::asking(login_path)
    }

    /// Resolving with `ask`, which `resolve` gives the login shell.
    pub(crate) fn asking(ask: fn() -> Option<String>) -> Self {
        Self {
            lookup: Arc::new(Mutex::new(Lookup::Asking(std::thread::spawn(ask)))),
            ask,
        }
    }

    /// The `PATH`, waiting for the shell at most until its deadline. After a miss it asks the
    /// shell again.
    pub fn wait(&self) -> Option<String> {
        let Ok(mut lookup) = self.lookup.lock() else {
            return None;
        };
        let found = match std::mem::replace(&mut *lookup, Lookup::Missed) {
            Lookup::Asking(asking) => asking.join().ok().flatten(),
            Lookup::Found(path) => Some(path),
            Lookup::Missed => (self.ask)(),
        };
        *lookup = found.clone().map_or(Lookup::Missed, Lookup::Found);
        found
    }
}

/// The user's shell: `SHELL`, or on macOS its default login shell when the application was opened
/// without one.
fn user_shell() -> Option<String> {
    std::env::var("SHELL")
        .ok()
        .filter(|shell| shell.starts_with('/'))
        .or_else(|| cfg!(target_os = "macos").then(|| "/bin/zsh".to_owned()))
}

/// The `PATH` of an interactive login shell, or `None` when the shell does not answer in time.
fn login_path() -> Option<String> {
    path_from(&user_shell()?, DEADLINE)
}

/// The `PATH` that `shell` prints as an interactive login shell within `deadline`.
fn path_from(shell: &str, deadline: Duration) -> Option<String> {
    let mut child = Command::new(shell)
        .args([
            "-l",
            "-i",
            "-c",
            &format!("printf '{MARKER}%s{MARKER}' \"$PATH\""),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    let output = child.wait_with_output().ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    let path = text.split(MARKER).nth(1)?;
    (!path.is_empty()).then(|| path.to_owned())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Duration;

    use super::{LoginPath, path_from};

    #[test]
    fn asks_the_shell_again_after_a_miss_and_keeps_what_it_found() {
        static ASKED: AtomicU32 = AtomicU32::new(0);
        fn second_answers() -> Option<String> {
            (ASKED.fetch_add(1, Ordering::SeqCst) >= 1).then(|| "/found/bin".to_owned())
        }
        let path = LoginPath::asking(second_answers);
        assert_eq!(path.wait(), None, "the shell at startup missed");
        assert_eq!(path.wait().as_deref(), Some("/found/bin"));
        assert_eq!(path.wait().as_deref(), Some("/found/bin"));
        assert_eq!(
            ASKED.load(Ordering::SeqCst),
            2,
            "a found PATH is not asked for again"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_shell_slower_than_three_seconds_still_answers() -> std::io::Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir()?;
        let shell = directory.path().join("slow-shell");
        std::fs::write(
            &shell,
            "#!/bin/sh\nsleep 3.5\nprintf '__LERVO_PATH__/slow/bin__LERVO_PATH__'\n",
        )?;
        std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o700))?;
        let shell = shell.to_string_lossy().into_owned();
        assert_eq!(
            path_from(&shell, super::DEADLINE).as_deref(),
            Some("/slow/bin")
        );
        assert_eq!(path_from(&shell, Duration::from_millis(200)), None);
        Ok(())
    }
}
