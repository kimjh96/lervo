//! The real session host program with a directory of its own.

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

/// A directory with its own core, state, and provider.
pub struct Place(tempfile::TempDir);

impl Place {
    pub fn new() -> Self {
        let place = Self(tempfile::tempdir().unwrap());
        let core = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/cutting-core.sh");
        copy_program(&core, &place.file("lervo"));
        started_before(&place.file("lervo"));
        place
    }

    pub fn file(&self, name: &str) -> PathBuf {
        self.0.path().join(name)
    }

    pub fn lines(&self, name: &str, with: &str) -> Vec<String> {
        let text = std::fs::read_to_string(self.file(name)).unwrap_or_default();
        let lines = text.lines().filter(|line| line.contains(with));
        lines.map(str::to_owned).collect()
    }

    /// Waits up to 10 s for `count` lines of `name` with `with` in them.
    pub fn until(&self, name: &str, with: &str, count: usize) {
        for _ in 0..200 {
            if self.lines(name, with).len() >= count {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        panic!("{name} never had {count} of {with}");
    }

    /// Starts the session host `program` with a core that behaves as `mode`. No window ever connects. The
    /// shared claims stay in this directory, so the test touches nothing of the user's.
    pub fn start(&self, program: &Path, mode: &str) -> Host {
        started_before(program);
        std::fs::write(self.file("mode"), mode).unwrap();
        Command::new(program)
            .args(["serve", "--state-dir"])
            .arg(self.file("state"))
            .arg("--lervo")
            .arg(self.file("lervo"))
            .env("HOME", self.file("home"))
            .env("XDG_STATE_HOME", self.file("home"))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(Host)
            .unwrap()
    }
}

/// Starts the new file `program` once and waits for its end, however long that takes. macOS checks
/// a new file for malware at its first start, one file after the other for the whole computer: 1.3 s
/// for a session host, and over 10 s behind the new programs of others. Without this, a test would
/// wait in that line within the bound of its first wait. The core ends as its input is empty.
pub fn started_before(program: &Path) {
    let mut first = Command::new(program);
    let ended = first
        .arg("--version")
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert!(ended.status.success(), "{ended:?}");
}

/// Copies the program `from` to `to` through `cp`, so this process never holds the copy open for
/// writing. Linux does not start a file that any process holds open so (`ETXTBSY`), and a child
/// that a test on another thread forks meanwhile holds what this process does until its `exec`.
pub fn copy_program(from: &Path, to: &Path) {
    let copied = Command::new("cp").arg(from).arg(to).status().unwrap();
    assert!(copied.success(), "{} was not copied", from.display());
}

/// The running program, ended with the test that started it, also one that fails.
pub struct Host(pub Child);

impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
