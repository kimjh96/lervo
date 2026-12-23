//! A log file bounded on disk. The session host's diagnostics, the resident core's errors, and the
//! shell's view moves each write one. A log keeps its current file and the one before it, so it
//! never holds more than twice its limit.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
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

    /// Appends `line`, on a line of its own also after one that a kill or a failed write cut short.
    pub fn write(&mut self, line: &str) -> io::Result<()> {
        let bytes = line.len() as u64;
        if self.size > 0 && self.size + bytes > self.limit {
            fs::rename(&self.path, rotated(&self.path))?;
            self.file = open_file(&self.path)?;
            self.size = 0;
        }
        // Counted before it is written: a write that fails may have left some of it.
        self.size += bytes;
        if ends_in_part_of_a_line(&mut self.file)? {
            self.size += 1;
            self.file.write_all(b"\n")?;
        }
        self.file.write_all(line.as_bytes())
    }
}

/// The rotated file beside `path`: `diagnostics.log.1`.
pub fn rotated(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".1");
    PathBuf::from(name)
}

fn ends_in_part_of_a_line(file: &mut File) -> io::Result<bool> {
    if file.seek(SeekFrom::End(0))? == 0 {
        return Ok(false);
    }
    let mut last = [0];
    file.seek(SeekFrom::End(-1))?;
    file.read_exact(&mut last)?;
    Ok(last != *b"\n")
}

fn open_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.create(true).read(true).append(true);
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

    #[test]
    fn a_line_after_one_that_was_cut_short_stands_alone() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("some.log");
        std::fs::write(&path, "{\"number\":0}\n{\"num")?;
        BoundedLog::open(path.clone(), 400)?.write("{\"number\":1}\n")?;
        BoundedLog::open(path.clone(), 400)?.write("{\"number\":2}\n")?;
        let text = std::fs::read_to_string(&path)?;
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(
            lines,
            [
                "{\"number\":0}",
                "{\"num",
                "{\"number\":1}",
                "{\"number\":2}"
            ]
        );
        Ok(())
    }
}
