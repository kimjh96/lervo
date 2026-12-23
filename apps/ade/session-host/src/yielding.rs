//! Starting a provider so that it, and everything it ever starts, yields the processor to the app
//! the person is using (ADR-0921). The session host and the core answer that app, and an agent's
//! tests and builds would otherwise compete with them on equal terms.
//!
//! macOS lowers a process at its start only, and what it starts inherits that, whatever the
//! command, the repository, or the provider. The call itself needs unsafe code, which this
//! workspace forbids, so the system's own tool makes it and then becomes the provider: the process
//! keeps its number, its streams, and how it ends.

use std::ffi::OsString;
use std::path::Path;

use lervo_session_core::ports::Launch;

use crate::diagnostics::{Diagnostics, Field};

/// The system's tool that starts a program at a lower quality of service.
const CLAMP: &str = "/usr/sbin/taskpolicy";
/// Utility: work a person waits for but does not watch. It keeps its speed while processors are
/// free, where background would run several times slower even then.
const CLAMP_ARGUMENTS: [&str; 2] = ["-c", "utility"];

/// `launch`, started so that it yields. It comes back unchanged where the system has no such tool,
/// which the diagnostics log says on macOS, and for a program that cannot be found, so that its
/// start fails as a missing program and not as the tool's.
pub(crate) fn yielding(launch: &Launch, diagnostics: &Diagnostics) -> Launch {
    if !cfg!(target_os = "macos") {
        return launch.clone();
    }
    if !is_program(Path::new(CLAMP)) {
        diagnostics.record(
            "session.not_yielding",
            &[
                ("session", Field::Code(&launch.session_id)),
                ("reason", Field::Code("clamp_missing")),
            ],
        );
        return launch.clone();
    }
    if !is_found(launch) {
        return launch.clone();
    }
    let mut arguments = CLAMP_ARGUMENTS.map(str::to_owned).to_vec();
    arguments.push(launch.program.clone());
    arguments.extend_from_slice(&launch.arguments);
    Launch {
        program: CLAMP.to_owned(),
        arguments,
        ..launch.clone()
    }
}

/// Whether the launch's program is there to run, by its path or through the launch's `PATH`.
fn is_found(launch: &Launch) -> bool {
    let program = Path::new(&launch.program);
    if program.components().count() > 1 {
        return is_program(&launch.working_directory.join(program));
    }
    let search = launch
        .environment
        .iter()
        .rfind(|(name, _)| name == "PATH")
        .map(|(_, value)| OsString::from(value))
        .or_else(|| std::env::var_os("PATH"));
    search.is_some_and(|search| {
        std::env::split_paths(&search).any(|directory| is_program(&directory.join(program)))
    })
}

#[cfg(unix)]
fn is_program(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata()
        .is_ok_and(|found| found.is_file() && found.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_program(path: &Path) -> bool {
    path.is_file()
}

#[cfg(all(test, target_os = "macos"))]
mod tests;
