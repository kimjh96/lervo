//! Whether the session host started with the login shell's `PATH`. The shell that starts it says
//! so on the command line, and the session host records it once it holds the lock, so the mark
//! always describes the session host that answers on the socket and never one that lost the lock
//! (pli_c4f02009).

use std::io::ErrorKind;
use std::path::Path;

/// Whether the shell that started the session host gave it the login shell's `PATH`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LoginPath {
    /// It did, or the session host started from somewhere else, such as a terminal, with that
    /// terminal's `PATH`.
    Given,
    /// The login shell did not answer in time, so the session host may not find `lervo`.
    Missing,
}

/// Writes `mark` when the session host started without the login `PATH`, and removes it when it
/// started with it.
pub fn record(mark: &Path, login_path: LoginPath) -> std::io::Result<()> {
    match login_path {
        LoginPath::Missing => std::fs::write(mark, b""),
        LoginPath::Given => match std::fs::remove_file(mark) {
            Err(error) if error.kind() != ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::{LoginPath, record};

    #[test]
    fn marks_a_session_host_without_the_login_path_and_clears_it_for_one_with_it()
    -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let mark = directory.path().join("session-host.no-login-path");
        record(&mark, LoginPath::Given)?;
        assert!(!mark.exists(), "nothing to clear");
        record(&mark, LoginPath::Missing)?;
        assert!(mark.exists());
        record(&mark, LoginPath::Given)?;
        assert!(!mark.exists());
        Ok(())
    }
}
