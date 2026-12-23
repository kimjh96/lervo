//! A log file bounded on disk. The session host's diagnostics, the resident core's errors, and the
//! shell's view moves each write one. A log keeps its current file and the one before it, so it
//! never holds more than twice its limit.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// Appends lines to the log, rotating it to `<name>.1` before a line would pass the limit.
pub struct BoundedLog {
    path: PathBuf,
    limit: u64,
    file: File,
    size: u64,
}

impl BoundedLog {
    /// Opens the log at `path`, whose current file holds at most `limit` bytes.
    pub fn open(path: PathBuf, limit: u64) -> io::Result<Self> {
        let file = open_file(&path)?;
        let size = file.metadata()?.len();
        Ok(Self {
            path,
            limit,
            file,
            size,
        })
    }

    pub fn write(&mut self, line: &str) -> io::Result<()> {
        let bytes = line.len() as u64;
        if self.size > 0 && self.size + bytes > self.limit {
            fs::rename(&self.path, rotated(&self.path))?;
            self.file = open_file(&self.path)?;
            self.size = 0;
        }
        self.file.write_all(line.as_bytes())?;
        self.size += bytes;
        Ok(())
    }
}

/// The rotated file beside `path`: `diagnostics.log.1`.
pub fn rotated(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".1");
    PathBuf::from(name)
}

fn open_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

#[cfg(test)]
mod tests {
    use super::{BoundedLog, rotated};

    #[test]
    fn keeps_two_files_and_drops_the_oldest_lines() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("some.log");
        let mut log = BoundedLog::open(path.clone(), 400)?;
        for number in 0..100_u64 {
            log.write(&format!("{{\"number\":{number}}}\n"))?;
        }
        let current = std::fs::read_to_string(&path)?;
        let previous = std::fs::read_to_string(rotated(&path))?;
        assert!(current.len() <= 400 && previous.len() <= 400);
        assert!(current.contains("\"number\":99}"));
        assert!(!current.contains("\"number\":0}") && !previous.contains("\"number\":0}"));
        Ok(())
    }
}
