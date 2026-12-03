//! The process table as `ps` shows it, with what each process's environment says about it.

use std::collections::BTreeMap;
use std::process::{Command, Stdio};

/// One line of the process table.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Process {
    pub(super) parent: u32,
    pub(super) group: u32,
    /// When it started, which tells it from a later one with the same number.
    pub(super) started: String,
    pub(super) ended: bool,
    pub(super) arguments: String,
    pub(super) mark: Mark,
}

pub(super) type Table = BTreeMap<u32, Process>;

/// What a process's environment says about it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Mark {
    /// Lervo runs it behind a session, where it may serve other agents too.
    Background,
    Unmarked,
    /// The system shows nobody its environment, as macOS does for its own programs.
    #[default]
    Unreadable,
}

/// The mark of a program Lervo runs behind a session, which what it starts inherits (core link,
/// "Programs Lervo runs behind a session").
const BACKGROUND: &str = "LERVO_BACKGROUND=1";

/// The lines of `ps -o pid=,ppid=,pgid=,stat=,lstart=,args=`; `lstart` is five words.
pub(super) fn parse(text: &str) -> Table {
    text.lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            let pid = words.next()?.parse().ok()?;
            let parent = words.next()?.parse().ok()?;
            let group = words.next()?.parse().ok()?;
            let ended = words.next()?.starts_with('Z');
            let started: Vec<&str> = words.by_ref().take(5).collect();
            let arguments: Vec<&str> = words.collect();
            let process = Process {
                parent,
                group,
                started: started.join(" "),
                ended,
                arguments: arguments.join(" "),
                mark: Mark::Unreadable,
            };
            Some((pid, process))
        })
        .collect()
}

fn ps(arguments: &[&str]) -> Option<String> {
    let output = Command::new("/bin/ps")
        .args(arguments)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    output.status.success().then_some(text)
}

pub(super) fn table() -> Option<Table> {
    let mut table = parse(&ps(&[
        "-axww",
        "-o",
        "pid=,ppid=,pgid=,stat=,lstart=,args=",
    ])?);
    mark(&mut table);
    (!table.is_empty()).then_some(table)
}

/// Reads each environment. Without any, every process is unreadable.
#[cfg(target_os = "linux")]
fn mark(table: &mut Table) {
    for (pid, process) in table {
        let Ok(environment) = std::fs::read(format!("/proc/{pid}/environ")) else {
            continue;
        };
        let mut variables = environment.split(|byte| *byte == 0);
        if variables.any(|variable| variable == BACKGROUND.as_bytes()) {
            process.mark = Mark::Background;
        } else if !environment.is_empty() {
            process.mark = Mark::Unmarked;
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn mark(table: &mut Table) {
    if let Some(text) = ps(&["-axwwE", "-o", "pid=,args="]) {
        read_marks(table, &text);
    }
}

/// The lines of `ps -E -o pid=,args=`: the arguments, then the environment when it can be read.
#[cfg_attr(target_os = "linux", allow(dead_code))]
pub(super) fn read_marks(table: &mut Table, text: &str) {
    for line in text.lines() {
        let mut words = line.split_whitespace();
        let pid = words.next().and_then(|pid| pid.parse::<u32>().ok());
        let Some(process) = pid.and_then(|pid| table.get_mut(&pid)) else {
            continue;
        };
        // Its own words may look like the mark, so only what follows them counts.
        let words: Vec<&str> = words.collect();
        let own = process.arguments.split_whitespace().count();
        let same = words.iter().copied().take(own);
        if words.len() <= own || !process.arguments.split_whitespace().eq(same) {
            continue;
        }
        process.mark = if words[own..].contains(&BACKGROUND) {
            Mark::Background
        } else {
            Mark::Unmarked
        };
    }
}

#[cfg(test)]
mod tests {
    use super::parse;

    const TABLE: &str = "\
  20 10 20 S Wed Dec  2 20:01:00 2026 claude --print
  21 20 21 S Wed Dec  2 20:02:00 2026 /bin/zsh -c pnpm test
";

    #[test]
    fn reads_a_line_of_the_table() {
        let table = parse(TABLE);
        let process = &table[&21];
        assert_eq!((process.parent, process.group), (20, 21));
        assert_eq!(process.started, "Wed Dec 2 20:02:00 2026");
        assert_eq!(process.arguments, "/bin/zsh -c pnpm test");
        assert!(!process.ended);
        assert!(parse("7 1 7 Z Wed Dec  2 20:00:00 2026 (gone)")[&7].ended);
    }
}
