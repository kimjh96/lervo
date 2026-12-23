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
}

impl BoundedLog {
    /// Opens the log at `path`, whose current file holds at most `limit` bytes.
    pub fn open(path: PathBuf, limit: u64) -> io::Result<Self> {
        let file = open_file(&path)?;
        Ok(Self { path, limit, file })
    }

    /// Appends `line`, on a line of its own also after one that a kill or a failed write cut short.
    pub fn write(&mut self, line: &str) -> io::Result<()> {
        // Read from the file each time: a write that fails leaves some of its bytes or none.
        let size = self.file.seek(SeekFrom::End(0))?;
        let ends_line: &[u8] = if ends_in_part_of_a_line(&mut self.file, size)? {
            b"\n"
        } else {
            b""
        };
        if size > 0 && size + (ends_line.len() + line.len()) as u64 > self.limit {
            self.rotate()?;
        } else {
            self.file.write_all(ends_line)?;
        }
        self.file.write_all(line.as_bytes())
    }

    fn rotate(&mut self) -> io::Result<()> {
        match fs::rename(&self.path, rotated(&self.path)) {
            // An earlier rotation moved the file and then could not open a new one.
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            moved => moved?,
        }
        self.file = open_file(&self.path)?;
        Ok(())
    }
}

/// The rotated file beside `path`: `diagnostics.log.1`.
pub fn rotated(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".1");
    PathBuf::from(name)
}

fn ends_in_part_of_a_line(file: &mut File, size: u64) -> io::Result<bool> {
    if size == 0 {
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

    #[test]
    fn writes_that_fail_do_not_count_toward_the_limit() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("some.log");
        let earlier = "{\"number\":0}\n";
        std::fs::write(&path, earlier)?;
        let mut log = BoundedLog::open(path.clone(), 40)?;
        // A file open only for reading refuses each write, as a full disk does.
        let writable = std::mem::replace(&mut log.file, std::fs::File::open(&path)?);
        for _ in 0..10 {
            assert!(log.write("{\"number\":1}\n").is_err());
        }
        log.file = writable;
        log.write("{\"number\":2}\n")?;
        assert!(!rotated(&path).exists());
        assert_eq!(
            std::fs::read_to_string(&path)?,
            format!("{earlier}{{\"number\":2}}\n")
        );
        Ok(())
    }

    #[test]
    fn goes_on_after_a_rotation_that_could_not_open_a_new_file() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("some.log");
        let mut log = BoundedLog::open(path.clone(), 20)?;
        log.write("{\"number\":0}\n")?;
        std::fs::rename(&path, rotated(&path))?;
        log.write("{\"number\":1}\n")?;
        assert_eq!(std::fs::read_to_string(&path)?, "{\"number\":1}\n");
        assert_eq!(std::fs::read_to_string(rotated(&path))?, "{\"number\":0}\n");
        Ok(())
    }

    #[test]
    fn the_line_end_after_a_cut_line_counts_toward_the_limit() -> std::io::Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("some.log");
        std::fs::write(&path, "0123456")?;
        BoundedLog::open(path.clone(), 10)?.write("ab\n")?;
        assert_eq!(std::fs::read_to_string(&path)?, "ab\n");
        assert_eq!(std::fs::read_to_string(rotated(&path))?, "0123456");
        Ok(())
    }
}
