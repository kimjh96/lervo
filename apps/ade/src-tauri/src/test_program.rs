//! Writes a test's stand-in program so that no process of the test binary holds it open for
//! writing when something starts it.
//!
//! Linux refuses to `exec` a file that any process holds open for writing (`ETXTBSY`). The tests
//! run on parallel threads, so a child that another test forks while this process writes the file
//! inherits the write descriptor until its own `exec` closes it. Starting the stand-in inside that
//! window failed the ADE checks with "Text file busy" (main at 6ab6b255b, run 50805981256). Here a
//! shell child opens, writes, and closes the file, and has exited before this returns, so the test
//! binary never holds a descriptor another fork could inherit.

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

/// Writes `script` to `path` as a program only its owner may read, write, and start.
pub fn write_program(path: &Path, script: &str) -> std::io::Result<()> {
    let mut child = Command::new("/bin/sh")
        .arg("-c")
        .arg("umask 077 && cat > \"$1\" && chmod 700 \"$1\"")
        .arg("sh")
        .arg(path)
        .stdin(Stdio::piped())
        .spawn()?;
    let mut input = child
        .stdin
        .take()
        .ok_or_else(|| std::io::Error::other("the shell's input was not piped"))?;
    input.write_all(script.as_bytes())?;
    drop(input);
    let status = child.wait()?;
    if status.success() {
        Ok(())
    } else {
        Err(std::io::Error::other(format!(
            "writing {} ended with {status}",
            path.display()
        )))
    }
}
