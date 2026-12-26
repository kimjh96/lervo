//! What another program tells, for as long as its caller can wait: the system's own programs may
//! take seconds to answer, or never do.

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Instant;

/// What `program` writes until it closes its output, or `None` when it has not by `until`: a part
/// may end inside a line. It is stopped then, and nothing waits for it to be gone.
pub(super) fn told_until(program: &mut Command, until: Instant) -> Option<String> {
    let mut running = program
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut output = running.stdout.take()?;
    let (told, bytes) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if output.read_to_end(&mut bytes).is_ok() {
            let _ = told.send(bytes);
        }
    });
    let bytes = bytes.recv_timeout(until.saturating_duration_since(Instant::now()));
    let _ = running.kill();
    std::thread::spawn(move || running.wait());
    Some(String::from_utf8_lossy(&bytes.ok()?).into_owned())
}

#[cfg(test)]
#[path = "../../tests/unit/family/told.rs"]
mod tests;
