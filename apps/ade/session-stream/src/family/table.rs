//! The process table as `ps` shows it, with what each process's environment says about it.

use std::collections::{BTreeMap, BTreeSet};
use std::process::{Command, Stdio};

/// One line of the process table.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Process {
    pub(super) parent: u32,
    pub(super) group: u32,
    /// When it started, in UTC, which tells it from a later one with the same number.
    pub(super) started: String,
    pub(super) ended: bool,
    /// The file name the system keeps of the program it runs, which a new title does not change.
    pub(super) program: String,
    /// The kernel session it is in, named by the process that leads or led it.
    pub(super) session: Option<u32>,
    pub(super) mark: Mark,
    /// The run of a session its environment says it came from.
    pub(super) run: Option<String>,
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
pub(super) const BACKGROUND: &str = "LERVO_BACKGROUND=1";
/// The variable that names the run of a session, which everything its provider starts inherits.
pub(crate) const RUN: &str = "LERVO_SESSION_TAG";

/// The lines of `ps -o pid=,ppid=,pgid=,stat=,lstart=,ucomm=`; `lstart` is five words, and a
/// program's name may be more than one.
pub(super) fn parse(text: &str) -> Table {
    text.lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            let pid = words.next()?.parse().ok()?;
            let parent = words.next()?.parse().ok()?;
            let group = words.next()?.parse().ok()?;
            let ended = words.next()?.starts_with('Z');
            let started: Vec<&str> = words.by_ref().take(5).collect();
            let program: Vec<&str> = words.collect();
            let process = Process {
                parent,
                group,
                started: started.join(" "),
                ended,
                program: program.join(" "),
                session: None,
                mark: Mark::Unreadable,
                run: None,
            };
            Some((pid, process))
        })
        .collect()
}

/// The columns `parse` reads.
const COLUMNS: &str = "pid=,ppid=,pgid=,stat=,lstart=,ucomm=";

/// The zone `ps` prints start times in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Zone {
    /// The same for as long as a process runs, so its start always reads the same.
    Utc,
    /// The one the host has now, which its user may change while processes run.
    Host,
}

fn ps(columns: &str, zone: Zone) -> Option<String> {
    let mut command = Command::new("/bin/ps");
    if zone == Zone::Utc {
        command.env("TZ", "UTC");
    }
    let output = command
        .args(["-ax", "-o", columns])
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    output.status.success().then_some(text)
}

/// The process table without the environments, so every process is unreadable.
pub(super) fn processes() -> Option<Table> {
    with_sessions(parse(&ps(COLUMNS, Zone::Utc)?))
}

/// When each process started, as `ps` prints it in `zone`.
pub(super) fn starts(zone: Zone) -> Option<BTreeMap<u32, String>> {
    let table = parse(&ps(COLUMNS, zone)?).into_iter();
    let starts: BTreeMap<u32, String> = table.map(|(pid, one)| (pid, one.started)).collect();
    (!starts.is_empty()).then_some(starts)
}

/// `processes`, with the resident memory of each in bytes, from one reading.
#[cfg(unix)]
pub(super) fn processes_with_resident() -> Option<(Table, BTreeMap<u32, u64>)> {
    let (text, resident) = split_resident(&ps(&format!("rss=,{COLUMNS}"), Zone::Utc)?);
    Some((with_sessions(parse(&text))?, resident))
}

/// Takes the leading column of resident kilobytes off each line `parse` reads.
#[cfg(unix)]
fn split_resident(text: &str) -> (String, BTreeMap<u32, u64>) {
    let (mut lines, mut resident) = (String::new(), BTreeMap::new());
    for line in text.lines() {
        let Some((kilobytes, rest)) = line.trim_start().split_once(' ') else {
            continue;
        };
        let pid = rest
            .split_whitespace()
            .next()
            .and_then(|pid| pid.parse().ok());
        if let (Some(pid), Ok(kilobytes)) = (pid, kilobytes.parse::<u64>()) {
            resident.insert(pid, kilobytes * 1024);
        }
        lines.push_str(rest);
        lines.push('\n');
    }
    (lines, resident)
}

fn with_sessions(mut table: Table) -> Option<Table> {
    for (pid, process) in &mut table {
        process.session = session(*pid);
    }
    (!table.is_empty()).then_some(table)
}

pub(super) fn table() -> Option<Table> {
    let mut table = processes()?;
    let all = table.keys().copied().collect();
    read_environments(&mut table, &all);
    Some(table)
}

#[cfg(unix)]
fn session(pid: u32) -> Option<u32> {
    let pid = nix::unistd::Pid::from_raw(i32::try_from(pid).ok()?);
    let session = nix::unistd::getsid(Some(pid)).ok()?;
    u32::try_from(session.as_raw()).ok()
}

#[cfg(not(unix))]
fn session(_pid: u32) -> Option<u32> {
    None
}

/// Reads the environment of each of `pids`. One that shows none stays unreadable.
#[cfg(target_os = "linux")]
pub(super) fn read_environments(table: &mut Table, pids: &BTreeSet<u32>) {
    for (pid, process) in table.iter_mut().filter(|(pid, _)| pids.contains(pid)) {
        let Ok(environment) = std::fs::read(format!("/proc/{pid}/environ")) else {
            continue;
        };
        let text = String::from_utf8_lossy(&environment);
        let variables: Vec<&str> = text.split('\0').filter(|text| !text.is_empty()).collect();
        read_environment(process, &[], &variables);
    }
}

#[cfg(target_os = "macos")]
pub(super) fn read_environments(table: &mut Table, pids: &BTreeSet<u32>) {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

    let what = ProcessRefreshKind::nothing()
        .with_cmd(UpdateKind::Always)
        .with_environ(UpdateKind::Always);
    let mut system = System::new();
    let pids: Vec<Pid> = pids.iter().copied().map(Pid::from_u32).collect();
    system.refresh_processes_specifics(ProcessesToUpdate::Some(&pids), true, what);
    for (pid, shown) in system.processes() {
        let Some(process) = table.get_mut(&pid.as_u32()) else {
            continue;
        };
        let text = |words: &[std::ffi::OsString]| -> Vec<String> {
            let text = |word: &std::ffi::OsString| word.to_string_lossy().into_owned();
            words.iter().map(text).collect()
        };
        let (arguments, variables) = (text(shown.cmd()), text(shown.environ()));
        let arguments: Vec<&str> = arguments.iter().map(String::as_str).collect();
        let variables: Vec<&str> = variables.iter().map(String::as_str).collect();
        read_environment(process, &arguments, &variables);
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub(super) fn read_environments(_table: &mut Table, _pids: &BTreeSet<u32>) {}

/// Notes what `environment` says of `process`. The kernel of macOS counts a program's arguments
/// from its start, so one that wrote one title over all of them, as Node does, shows the first of
/// its variables as its last `arguments`. A word like a variable before other words is an argument.
pub(super) fn read_environment(process: &mut Process, arguments: &[&str], environment: &[&str]) {
    if environment.is_empty() {
        return;
    }
    let moved = arguments.iter().rev().take_while(|word| is_variable(word));
    process.mark = Mark::Unmarked;
    for variable in environment.iter().chain(moved) {
        if *variable == BACKGROUND {
            process.mark = Mark::Background;
        }
        if let Some((RUN, run)) = variable.split_once('=') {
            process.run = Some(run.to_owned());
        }
    }
}

fn is_variable(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

#[cfg(test)]
mod tests {
    use super::{Mark, parse, read_environment, split_resident};

    #[test]
    fn reads_a_line_of_the_table() {
        let table = parse("  21 20 21 S Wed Dec  2 20:02:00 2026     Test Runner\n");
        let process = &table[&21];
        assert_eq!((process.parent, process.group), (20, 21));
        assert_eq!(process.program, "Test Runner");
        assert_eq!(process.started, "Wed Dec 2 20:02:00 2026");
        assert!(!process.ended);
        assert!(parse("7 1 7 Z Wed Dec  2 20:00:00 2026")[&7].ended);
    }

    #[test]
    fn takes_the_resident_memory_off_a_line() {
        let (text, resident) =
            split_resident("  2048    21 20 21 S Wed Dec  2 20:02:00 2026 node\n");
        assert_eq!(resident[&21], 2 * 1024 * 1024);
        assert_eq!(parse(&text)[&21].program, "node");
    }

    #[test]
    fn reads_the_variables_a_new_title_moved_among_the_arguments() {
        let mut process = parse("7 1 7 S Wed Dec  2 20:00:00 2026")[&7].clone();
        let title = ["node (vitest 1)", "HOME=/h", "LERVO_SESSION_TAG=ses_1:7"];
        read_environment(&mut process, &title, &["PATH=/bin"]);
        assert_eq!(process.run.as_deref(), Some("ses_1:7"));
        assert_eq!(process.mark, Mark::Unmarked);
    }

    #[test]
    fn takes_no_argument_for_a_variable() {
        let mut process = parse("7 1 7 S Wed Dec  2 20:00:00 2026")[&7].clone();
        let words = ["grep", "LERVO_BACKGROUND=1", "lervo-session-host"];
        read_environment(
            &mut process,
            &words,
            &["HOME=/h", "NOTE=LERVO_BACKGROUND=1"],
        );
        assert_eq!((process.mark, process.run), (Mark::Unmarked, None));
    }

    #[test]
    fn cannot_read_a_program_without_an_environment() {
        let mut process = parse("7 1 7 S Wed Dec  2 20:00:00 2026")[&7].clone();
        read_environment(&mut process, &["/bin/sleep", "300"], &[]);
        assert_eq!(process.mark, Mark::Unreadable);
    }
}
