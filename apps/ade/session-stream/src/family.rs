//! Ending a provider that does not stop, together with what it started and nothing else. A process
//! counts as started by it when its parent does, or when it is in a process group that the provider
//! or one of those leads: the provider leads a group of its own from its start. A process nobody
//! can tell about, such as one that left its group after its parent ended, is not ended, and
//! neither is one that Lervo runs behind a session.

use std::collections::{BTreeMap, BTreeSet};
use std::process::{Command, Stdio};
use std::time::Duration;

/// How often the processes are looked at again until none is left.
const ROUNDS: usize = 10;
const BETWEEN_ROUNDS: Duration = Duration::from_millis(100);

/// What became of a provider that was ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ended {
    /// Whether the provider itself is gone.
    pub provider: bool,
    /// Whether processes it started were ended with it.
    pub work: bool,
    /// Whether some of what it started still runs, or may.
    pub left: bool,
}

/// One line of the process table.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Process {
    parent: u32,
    group: u32,
    /// When it started, which tells it from a later one with the same number.
    started: String,
    ended: bool,
    arguments: String,
    mark: Mark,
}

type Table = BTreeMap<u32, Process>;

/// What a process's environment says about it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Mark {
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
fn parse(text: &str) -> Table {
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

fn table() -> Option<Table> {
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
fn read_marks(table: &mut Table, text: &str) {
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

/// The processes that `known` started, with `known` themselves, and whether some of them were left
/// out: those Lervo runs behind a session, with what they started, and one that only its group ties
/// to them and whose environment nobody can read. An unreadable one with a parent among them is
/// what that parent is. `own` is never among them.
fn family(table: &Table, known: &BTreeSet<u32>, own: u32) -> (BTreeSet<u32>, bool) {
    let mut spared: BTreeSet<u32> = table
        .iter()
        .filter(|(pid, process)| process.mark == Mark::Background && !known.contains(pid))
        .map(|(pid, _)| *pid)
        .collect();
    while let Some(child) = table.iter().find_map(|(pid, process)| {
        let started = spared.contains(&process.parent) && !known.contains(pid);
        (started && !spared.contains(pid)).then_some(*pid)
    }) {
        spared.insert(child);
    }
    let mut members = known.clone();
    loop {
        let found = table.iter().find_map(|(pid, process)| {
            let child = members.contains(&process.parent);
            let unsure = process.mark == Mark::Unreadable && !child;
            let theirs = (child || members.contains(&process.group)) && !unsure;
            let new = *pid != own && !members.contains(pid) && !spared.contains(pid);
            (theirs && new).then_some(*pid)
        });
        match found {
            Some(pid) => members.insert(pid),
            None => break,
        };
    }
    let left = table.iter().any(|(pid, process)| {
        let tied = members.contains(&process.parent) || members.contains(&process.group);
        tied && *pid != own && !members.contains(pid) && !process.ended
    });
    (members, left)
}

/// Ends the provider `pid` with what it started. A blocking call.
#[cfg(unix)]
pub fn end(pid: u32) -> Ended {
    use nix::sys::signal::{Signal, kill};
    use nix::unistd::Pid;

    let own = std::process::id();
    let Some(first) = table() else {
        // Without the process table only the provider itself is known for sure.
        if let Ok(pid) = i32::try_from(pid) {
            let _ = kill(Pid::from_raw(pid), Signal::SIGKILL);
        }
        return Ended {
            provider: true,
            work: false,
            left: true,
        };
    };
    let (mut members, mut lervo) = family(&first, &BTreeSet::from([pid]), own);
    // Each member as it was when it was found, so a later process of the same number is spared.
    let mut seen: BTreeMap<u32, String> = BTreeMap::new();
    let note = |table: &Table, members: &BTreeSet<u32>, seen: &mut BTreeMap<u32, String>| {
        for member in members {
            if let Some(process) = table.get(member) {
                seen.entry(*member)
                    .or_insert_with(|| process.started.clone());
            }
        }
    };
    note(&first, &members, &mut seen);
    let work = members
        .iter()
        .any(|member| *member != pid && first.get(member).is_some_and(|process| !process.ended));
    let mut now = Some(first);
    for _ in 0..ROUNDS {
        let Some(table) = now.take().or_else(self::table) else {
            break;
        };
        let (found, more) = family(&table, &members, own);
        let fresh: BTreeSet<u32> = found
            .into_iter()
            .filter(|member| {
                let same = |process: &Process| {
                    seen.get(member)
                        .is_none_or(|started| *started == process.started)
                };
                table.get(member).is_some_and(same)
            })
            .collect();
        lervo |= more;
        note(&table, &fresh, &mut seen);
        members.extend(&fresh);
        let alive: Vec<u32> = alive(&table, &seen);
        if alive.is_empty() {
            return Ended {
                provider: true,
                work,
                left: lervo,
            };
        }
        for member in alive {
            if let Ok(member) = i32::try_from(member) {
                let _ = kill(Pid::from_raw(member), Signal::SIGKILL);
            }
        }
        std::thread::sleep(BETWEEN_ROUNDS);
    }
    let Some(table) = table() else {
        return Ended {
            provider: true,
            work,
            left: true,
        };
    };
    let alive = alive(&table, &seen);
    Ended {
        provider: !alive.contains(&pid),
        work,
        left: lervo || !alive.is_empty(),
    }
}

/// The processes of `seen` that still run, each the one that was seen.
fn alive(table: &Table, seen: &BTreeMap<u32, String>) -> Vec<u32> {
    seen.iter()
        .filter(|(pid, started)| {
            let same = |process: &Process| process.started == **started && !process.ended;
            table.get(pid).is_some_and(same)
        })
        .map(|(pid, _)| *pid)
        .collect()
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::{Table, family, parse, read_marks};

    const TABLE: &str = "\
  10 1 10 Ss Wed Dec  2 20:00:00 2026 /sbin/host
  20 10 20 S Wed Dec  2 20:01:00 2026 claude --print
  21 20 21 S Wed Dec  2 20:02:00 2026 /bin/zsh -c pnpm test
  22 21 21 S Wed Dec  2 20:02:01 2026 node vitest
  23 1 21 S Wed Dec  2 20:02:02 2026 node worker
  24 1 20 S Wed Dec  2 20:02:03 2026 /bin/sleep 300
  25 20 20 S Wed Dec  2 20:03:00 2026 node supervisor
  26 25 20 S Wed Dec  2 20:03:01 2026 git status
  28 26 20 S Wed Dec  2 20:03:01 2026 git fetch
  27 20 20 S Wed Dec  2 20:03:02 2026 grep LERVO_BACKGROUND=1 lervo-session-host
  30 10 30 S Wed Dec  2 20:01:00 2026 claude --print
  31 30 31 S Wed Dec  2 20:01:00 2026 /bin/zsh -c pnpm dev
  40 1 40 S Wed Dec  2 20:04:00 2026 node somebody
";

    /// The system's own programs show no environment.
    const ENVIRONMENTS: &str = "\
  10 /sbin/host
  20 claude --print HOME=/h PATH=/bin
  21 /bin/zsh -c pnpm test
  22 node vitest HOME=/h NOTE=LERVO_BACKGROUND=1
  23 node worker HOME=/h
  24 /bin/sleep 300
  25 node supervisor HOME=/h LERVO_BACKGROUND=1
  26 git status HOME=/h LERVO_BACKGROUND=1
  28 git fetch
  27 grep LERVO_BACKGROUND=1 lervo-session-host HOME=/h
  30 claude --print HOME=/h
  31 /bin/zsh -c pnpm dev
  40 node somebody HOME=/h
";

    fn processes() -> Table {
        let mut table = parse(TABLE);
        read_marks(&mut table, ENVIRONMENTS);
        table
    }

    #[test]
    fn finds_what_a_provider_started_and_nothing_else() {
        let (found, left) = family(&processes(), &BTreeSet::from([20]), 10);
        // Its shell, whose environment nobody can read, and what that runs, and one whose parent
        // ended but that stayed in the group. Not another agent's provider or its shell, and not a
        // process nobody can tell about. What Lervo runs behind the session is left with what it
        // started, and so is one whose parent ended and that nobody can read. No name counts.
        assert_eq!(found, BTreeSet::from([20, 21, 22, 23, 27]));
        assert!(left);
    }

    #[test]
    fn says_that_nothing_is_left_when_everything_was_found() {
        let mut table = processes();
        for pid in [24, 25, 26, 28] {
            table.remove(&pid);
        }
        let (found, left) = family(&table, &BTreeSet::from([20]), 10);
        assert_eq!(found, BTreeSet::from([20, 21, 22, 23, 27]));
        assert!(!left);
    }

    #[test]
    fn ends_nothing_by_its_group_when_no_environment_can_be_read() {
        let (found, left) = family(&parse(TABLE), &BTreeSet::from([20]), 10);
        assert!(!found.contains(&23) && !found.contains(&24));
        assert!(found.contains(&22));
        assert!(left);
    }

    #[test]
    fn never_finds_the_session_host_itself() {
        let (found, _) = family(&processes(), &BTreeSet::from([20]), 23);
        assert!(!found.contains(&23));
    }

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
