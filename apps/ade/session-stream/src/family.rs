//! Ending a provider together with what it started and nothing else: at once when it does not
//! stop, or asked first with SIGTERM when its session ends. A process counts as started by it when
//! its parent does, or when it is in a process group that the provider or one of those leads: the
//! provider leads a group of its own from its start. A process nobody can tell about, such as one
//! that left its group after its parent ended, is not ended, and neither is one that Lervo runs
//! behind a session.

mod table;

use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

use table::{Mark, Process, Table, table};

/// How often the processes are looked at again until none is left.
const ROUNDS: usize = 10;
const BETWEEN_ROUNDS: Duration = Duration::from_millis(100);
/// How often they are looked at while those asked to end may still do so by themselves.
const WHILE_ASKED: Duration = Duration::from_millis(250);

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

/// A provider and what it started, each known by its number and its start time, so a later
/// process of the same number is never taken for one of them. The provider must not have been
/// waited for: until then its number, and the number of the group it leads, stay its own.
pub struct Family {
    provider: u32,
    /// Each member as it was when it was found.
    seen: BTreeMap<u32, String>,
    members: BTreeSet<u32>,
    /// Whether processes it started ran when it was first looked at.
    work: bool,
    /// Whether something tied to it was left out: Lervo's own, or one nobody can trace to it.
    left: bool,
    /// Without the process table only the provider itself is known.
    blind: bool,
    /// The table it was found in, which the first look of its end reuses.
    first: Option<Table>,
}

#[cfg(unix)]
impl Family {
    /// Finds the provider `pid` with what it started now. A blocking call.
    pub fn find(pid: u32) -> Self {
        Self::find_after(pid, None)
    }

    /// Finds the provider `pid` with what it started now, and with what `earlier` found of it that
    /// still runs. A process that leads a group of its own loses its tie to the provider when the
    /// provider ends, as its parent becomes the system's first process, so only an earlier look
    /// still knows it. A blocking call.
    pub fn find_after(pid: u32, earlier: Option<Self>) -> Self {
        let (seen, mut members) = earlier
            .filter(|earlier| earlier.provider == pid && !earlier.blind)
            .map(|earlier| (earlier.seen, earlier.members))
            .unwrap_or_default();
        members.insert(pid);
        let mut family = Self {
            provider: pid,
            seen,
            members,
            work: false,
            left: false,
            blind: false,
            first: None,
        };
        let Some(first) = table() else {
            family.blind = true;
            return family;
        };
        family.look(&first);
        family.work = family.members.iter().any(|member| {
            *member != pid && first.get(member).is_some_and(|process| !process.ended)
        });
        family.first = Some(first);
        family
    }

    /// Finds the provider `pid` with what it started, and asks each of them that runs to end with
    /// SIGTERM, so each can run its own shutdown, such as a provider's session-end hook. A
    /// blocking call.
    pub fn ask(pid: u32) -> Self {
        Self::ask_after(pid, None)
    }

    /// As `ask`, with what `earlier` found of the provider (`find_after`).
    pub fn ask_after(pid: u32, earlier: Option<Self>) -> Self {
        let mut family = Self::find_after(pid, earlier);
        // The table is old by the time the family ends, so its end looks again.
        let asked = match family.first.take() {
            Some(table) => alive(&table, &family.seen),
            None => vec![pid],
        };
        signal(&asked, nix::sys::signal::Signal::SIGTERM);
        family
    }

    /// Waits until each member ended, or `until`, and then ends with SIGKILL what still runs. What
    /// was found meanwhile, such as a hook the provider started as it was asked to end, is only
    /// killed then. A blocking call.
    pub fn end(mut self, until: Instant) -> Ended {
        use nix::sys::signal::Signal;

        if self.blind {
            signal(&[self.provider], Signal::SIGKILL);
            return self.ended(true, true);
        }
        let mut rounds = 0;
        loop {
            let Some(table) = self.first.take().or_else(table) else {
                signal(&[self.provider], Signal::SIGKILL);
                return self.ended(true, true);
            };
            self.look(&table);
            let alive = alive(&table, &self.seen);
            if alive.is_empty() {
                return self.ended(true, false);
            }
            let now = Instant::now();
            if now < until {
                std::thread::sleep(WHILE_ASKED.min(until - now));
                continue;
            }
            if rounds == ROUNDS {
                return self.ended(!alive.contains(&self.provider), true);
            }
            rounds += 1;
            signal(&alive, Signal::SIGKILL);
            std::thread::sleep(BETWEEN_ROUNDS);
        }
    }

    /// Adds what the members started since, and drops a member whose number another process took.
    fn look(&mut self, table: &Table) {
        // The one that was seen is gone, so a process of its number is looked at as a new one.
        let reused: Vec<u32> = self
            .seen
            .iter()
            .filter(|(pid, started)| {
                let other = |process: &Process| process.started != **started;
                table.get(pid).is_some_and(other)
            })
            .map(|(pid, _)| *pid)
            .collect();
        for pid in reused {
            self.seen.remove(&pid);
            self.members.remove(&pid);
        }
        let (found, more) = family(table, &self.members, std::process::id());
        self.left |= more;
        for member in found {
            let Some(process) = table.get(&member) else {
                continue;
            };
            let started = self
                .seen
                .entry(member)
                .or_insert_with(|| process.started.clone());
            if *started == process.started {
                self.members.insert(member);
            }
        }
    }

    fn ended(&self, provider: bool, left: bool) -> Ended {
        Ended {
            provider,
            work: self.work,
            left: self.left || left,
        }
    }
}

/// Ends the provider `pid` with what it started, at once. A blocking call.
#[cfg(unix)]
pub fn end(pid: u32) -> Ended {
    Family::find(pid).end(Instant::now())
}

/// Sends `signal` to each of `processes`, never to a group, to the first process, or to this one.
#[cfg(unix)]
fn signal(processes: &[u32], signal: nix::sys::signal::Signal) {
    let own = std::process::id();
    for process in processes {
        if *process <= 1 || *process == own {
            continue;
        }
        if let Ok(process) = i32::try_from(*process) {
            let _ = nix::sys::signal::kill(nix::unistd::Pid::from_raw(process), signal);
        }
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

    use super::family;
    use super::table::{Table, parse, read_marks};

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
    fn keeps_what_an_earlier_look_found_after_the_provider_ended() {
        let mut family = super::Family {
            provider: 20,
            seen: [
                (20, "Wed Dec 2 20:01:00 2026".to_owned()),
                (21, "Wed Dec 2 20:02:00 2026".to_owned()),
            ]
            .into(),
            members: BTreeSet::from([20, 21]),
            work: false,
            left: false,
            blind: false,
            first: None,
        };
        // The provider is gone, and its shell, which leads a group of its own, now has the
        // system's first process as its parent: nothing in the table ties it to the provider.
        let table = parse(
            "  21 1 21 S Wed Dec  2 20:02:00 2026 /bin/zsh -c pnpm test\n  22 21 21 S Wed Dec  2 20:02:01 2026 node vitest\n  40 1 40 S Wed Dec  2 20:04:00 2026 node somebody\n",
        );
        family.look(&table);
        assert_eq!(family.members, BTreeSet::from([20, 21, 22]));
        assert_eq!(super::alive(&table, &family.seen), vec![21, 22]);
    }

    #[test]
    fn drops_a_member_whose_number_another_process_took() {
        let mut family = super::Family {
            provider: 20,
            seen: [(20, "Wed Dec 2 20:01:00 2026".to_owned())].into(),
            members: BTreeSet::from([20]),
            work: false,
            left: false,
            blind: false,
            first: None,
        };
        // The provider ended, and a later process of its number leads a group of its own.
        let table = parse(
            "  20 1 20 S Wed Dec  2 21:00:00 2026 node later\n  50 20 20 S Wed Dec  2 21:00:01 2026 node theirs\n",
        );
        family.look(&table);
        assert_eq!(family.members, BTreeSet::new());
        assert!(super::alive(&table, &family.seen).is_empty());
    }
}
