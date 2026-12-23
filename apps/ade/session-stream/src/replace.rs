//! Replacing this program with another one inside the same process.

use std::ffi::{CString, OsStr};
use std::io::{Error, ErrorKind};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

/// Runs the file at `executable` with `arguments` in this program's place, and returns only when
/// the system refused. This program then goes on as it was: the `exec` of the standard library
/// first lets a write to a closed pipe end the process, and leaves that so when it fails.
#[must_use]
pub fn replace_program(executable: &Path, arguments: &[String]) -> Error {
    let text = |text: &OsStr| CString::new(text.as_bytes());
    let named = std::iter::once(executable.as_os_str());
    let line: Result<Vec<CString>, _> = named
        .chain(arguments.iter().map(OsStr::new))
        .map(text)
        .collect();
    let Ok(line) = line else {
        return Error::from(ErrorKind::InvalidInput);
    };
    match nix::unistd::execv(&line[0], &line) {
        Ok(never) => match never {},
        Err(error) => error.into(),
    }
}
