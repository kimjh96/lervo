//! Ending a provider that does not stop, together with what it started and nothing else. A process
//! counts as started by it when its parent does, or when it is in a process group that the provider
//! or one of those leads: the provider leads a group of its own from its start. A process nobody
//! can tell about, such as one that left its group after its parent ended, is not ended.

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
}

type Table = BTreeMap<u32, Process>;

impl Process {
    /// Lervo's own session host and core, which serve other agents too.
    fn is_lervo(&self) -> bool {
        let words: Vec<&str> = self.arguments.split_whitespace().collect();
        let named = |word: &&str| word.rsplit('/').next() == Some("lervo-session-host");
        words.iter().any(named)
            || words
                .windows(3)
                .any(|three| three == ["application", "serve", "--stdio"])
    }
}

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
            };
            Some((pid, process))
        })
        .collect()
}

fn table() -> Option<Table> {
    let output = Command::new("/bin/ps")
        .args(["-axww", "-o", "pid=,ppid=,pgid=,stat=,lstart=,args="])
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let table = parse(&String::from_utf8_lossy(&output.stdout));
    (output.status.success() && !table.is_empty()).then_some(table)
}

/// The processes that `known` started, with `known` themselves, and whether some of them were left
/// out because they are Lervo's own or Lervo started them. `own` is never among them.
fn family(table: &Table, known: &BTreeSet<u32>, own: u32) -> (BTreeSet<u32>, bool) {
    let mut lervo: BTreeSet<u32> = table
        .iter()
        .filter(|(pid, process)| **pid == own || process.is_lervo())
        .map(|(pid, _)| *pid)
        .collect();
    while let Some(child) = table.iter().find_map(|(pid, process)| {
        let started = lervo.contains(&process.parent) && !known.contains(pid);
        // The session host starts providers; what another core or host started is not theirs.
        (started && process.parent != own && !lervo.contains(pid)).then_some(*pid)
    }) {
        lervo.insert(child);
    }
    let (mut members, mut left) = (known.clone(), false);
    loop {
        let mut grew = false;
        for (pid, process) in table {
            let started = members.contains(&process.parent) || members.contains(&process.group);
            if !started || members.contains(pid) {
                continue;
            }
            if lervo.contains(pid) {
                left |= *pid != own;
                continue;
            }
            members.insert(*pid);
            grew = true;
        }
        if !grew {
            return (members, left);
        }
    }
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

    use super::{family, parse};

    const TABLE: &str = "\
  10 1 10 Ss Wed Dec  2 20:00:00 2026 /sbin/host
  20 10 20 S Wed Dec  2 20:01:00 2026 claude --print
  21 20 21 S Wed Dec  2 20:02:00 2026 /bin/zsh -c pnpm test
  22 21 21 S Wed Dec  2 20:02:01 2026 node vitest
  23 1 21 S Wed Dec  2 20:02:02 2026 node worker
  24 1 20 S Wed Dec  2 20:02:03 2026 sleep 300
  25 20 20 S Wed Dec  2 20:03:00 2026 node /opt/lervo application serve --stdio
  26 25 20 S Wed Dec  2 20:03:01 2026 git status
  28 26 20 S Wed Dec  2 20:03:01 2026 git fetch
  27 20 20 S Wed Dec  2 20:03:02 2026 /Applications/Lervo.app/lervo-session-host serve
  30 10 30 S Wed Dec  2 20:01:00 2026 claude --print
  31 30 31 S Wed Dec  2 20:01:00 2026 /bin/zsh -c pnpm dev
  40 1 40 S Wed Dec  2 20:04:00 2026 node somebody
";

    #[test]
    fn finds_what_a_provider_started_and_nothing_else() {
        let (found, lervo) = family(&parse(TABLE), &BTreeSet::from([20]), 10);
        // Its shell and what that runs, one whose parent ended but that stayed in the group, and
        // one in the provider's own group. Not the session host, not another agent's provider or
        // its shell, and not a process nobody can tell about.
        // Lervo's own, which serve others, are left with what they started.
        assert_eq!(found, BTreeSet::from([20, 21, 22, 23, 24]));
        assert!(lervo);
    }

    #[test]
    fn never_finds_the_session_host_itself() {
        let (found, _) = family(&parse(TABLE), &BTreeSet::from([20]), 24);
        assert!(!found.contains(&24));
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
