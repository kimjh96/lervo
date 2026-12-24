// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

use super::table::{Table, parse, read_environment};
use super::{Family, Left, Program, Root, Why, alive, family};

const TABLE: &str = "\
  10 1 10 Ss Wed Dec  2 20:00:00 2026
  20 10 20 S Wed Dec  2 20:01:00 2026
  21 20 21 S Wed Dec  2 20:02:00 2026
  22 21 21 S Wed Dec  2 20:02:01 2026
  23 1 21 S Wed Dec  2 20:02:02 2026
  24 1 20 S Wed Dec  2 20:02:03 2026
  25 20 20 S Wed Dec  2 20:03:00 2026
  26 25 20 S Wed Dec  2 20:03:01 2026
  28 26 20 S Wed Dec  2 20:03:01 2026
  30 10 30 S Wed Dec  2 20:01:00 2026
  31 30 31 S Wed Dec  2 20:01:00 2026
  40 1 40 S Wed Dec  2 20:04:00 2026
";

/// The system's own programs, such as 10, 21, 24, 28, and 31, show no environment.
const ENVIRONMENTS: &str = "\
  20 HOME=/h PATH=/bin
  22 HOME=/h NOTE=LERVO_BACKGROUND=1
  23 HOME=/h
  25 HOME=/h LERVO_BACKGROUND=1
  26 HOME=/h LERVO_BACKGROUND=1
  30 HOME=/h
  40 HOME=/h
";

/// The provider 20 with a command that runs in the kernel session 21, what the finished command of
/// the kernel session 50 left, and two daemons.
const COMMANDS: &str = "\
  10 1 10 Ss Wed Dec  2 20:00:00 2026
  20 10 20 S Wed Dec  2 20:01:00 2026
  21 20 21 S Wed Dec  2 20:02:00 2026
  22 21 21 S Wed Dec  2 20:02:01 2026
  23 1 21 S Wed Dec  2 20:02:02 2026
  51 1 50 S Wed Dec  2 20:03:00 2026
  52 51 50 S Wed Dec  2 20:03:01 2026
  53 1 50 S Wed Dec  2 20:03:02 2026
  54 1 54 S Wed Dec  2 20:03:03 2026
  60 1 60 S Wed Dec  2 20:04:00 2026
  61 60 60 S Wed Dec  2 20:04:01 2026
  70 1 50 S Wed Dec  2 20:05:00 2026
  71 1 71 S Wed Dec  2 20:05:01 2026
";

/// 54 leads a group but not its kernel session, as `timeout` does. 70 is Lervo's own. 71 is
/// another run's.
const COMMAND_ENVIRONMENTS: &str = "\
  20 LERVO_SESSION_TAG=ses_1:7
  22 LERVO_SESSION_TAG=ses_1:7
  23 LERVO_SESSION_TAG=ses_1:7
  51 LERVO_SESSION_TAG=ses_1:7
  54 LERVO_SESSION_TAG=ses_1:7
  60 LERVO_SESSION_TAG=ses_1:7
  61 LERVO_SESSION_TAG=ses_1:7
  70 LERVO_SESSION_TAG=ses_1:7 LERVO_BACKGROUND=1
  71 LERVO_SESSION_TAG=ses_2:7
";

const SESSIONS: [(u32, u32); 13] = [
    (10, 10),
    (20, 10),
    (21, 21),
    (22, 21),
    (23, 21),
    (51, 50),
    (52, 50),
    (53, 50),
    (54, 50),
    (60, 60),
    (61, 60),
    (70, 50),
    (71, 70),
];

fn table(processes: &str, environments: &str) -> Table {
    let mut table = parse(processes);
    for line in environments.lines() {
        let words: Vec<&str> = line.split_whitespace().collect();
        let process = table.get_mut(&words[0].parse().unwrap()).unwrap();
        read_environment(process, &[], &words[1..]);
    }
    table
}

fn processes() -> Table {
    table(TABLE, ENVIRONMENTS)
}

fn commands() -> Table {
    let mut table = table(COMMANDS, COMMAND_ENVIRONMENTS);
    for (pid, session) in SESSIONS {
        table.get_mut(&pid).unwrap().session = Some(session);
    }
    table
}

/// `commands()` while the shell of the kernel session 50 still ran.
fn before() -> Table {
    let mut table = commands();
    let mut shell = table[&21].clone();
    shell.session = Some(50);
    table.insert(50, shell);
    table.get_mut(&51).unwrap().parent = 50;
    table
}

/// The provider's family after a look during the command of the kernel session 50.
fn looked() -> Family {
    let mut family = Family::of(&root(), None);
    family.commands.note(&before(), 20);
    family
}

fn pids(programs: &[Program]) -> Vec<u32> {
    programs.iter().map(|program| program.pid).collect()
}

fn root() -> Root {
    Root {
        pid: 20,
        run: "ses_1:7".to_owned(),
    }
}

fn seen(members: &[(u32, &str)]) -> Family {
    let mut family = Family::of(&root(), None);
    for (pid, started) in members {
        family
            .seen
            .insert(*pid, format!("Wed Dec 2 {started} 2026"));
        family.members.insert(*pid);
    }
    family
}

#[test]
fn finds_what_a_provider_started_and_nothing_else() {
    let (found, left) = family(&processes(), &root(), &BTreeSet::from([20]), 10);
    // Its shell, whose environment nobody can read, and what that runs, and one whose parent
    // ended but that stayed in the group. Not another agent's provider or its shell, and not a
    // process nobody can tell about. What Lervo runs behind the session is left with what it
    // started, and so is one whose parent ended and that nobody can read. No name counts.
    assert_eq!(found, BTreeSet::from([20, 21, 22, 23]));
    assert!(left);
}

#[test]
fn says_that_nothing_is_left_when_everything_was_found() {
    let mut table = processes();
    for pid in [24, 25, 26, 28] {
        table.remove(&pid);
    }
    let (found, left) = family(&table, &root(), &BTreeSet::from([20]), 10);
    assert_eq!(found, BTreeSet::from([20, 21, 22, 23]));
    assert!(!left);
}

#[test]
fn ends_nothing_by_its_group_when_no_environment_can_be_read() {
    let (found, left) = family(&parse(TABLE), &root(), &BTreeSet::from([20]), 10);
    assert!(!found.contains(&23) && !found.contains(&24));
    assert!(found.contains(&22));
    assert!(left);
}

#[test]
fn never_finds_the_session_host_itself() {
    let (found, _) = family(&processes(), &root(), &BTreeSet::from([20]), 23);
    assert!(!found.contains(&23));
}

#[test]
fn ends_with_its_session_what_names_the_run_and_leaves_a_daemon() {
    let (found, left) = family(&commands(), &root(), &BTreeSet::from([20]), 10);
    assert_eq!(found, BTreeSet::from([20, 21, 22, 23, 51, 52, 54]));
    assert!(left, "the daemon and the unreadable 53 may be left");
}

#[test]
fn keeps_what_an_earlier_look_found_after_the_provider_ended() {
    let mut family = seen(&[(20, "20:01:00"), (21, "20:02:00")]);
    // The provider is gone, and its shell, which leads a group of its own, now has the system's
    // first process as its parent: nothing in the table ties it to the provider.
    let table = parse(
        "  21 1 21 S Wed Dec  2 20:02:00 2026\n  22 21 21 S Wed Dec  2 20:02:01 2026\n  40 1 40 S Wed Dec  2 20:04:00 2026\n",
    );
    family.look(&table);
    assert_eq!(family.members, BTreeSet::from([20, 21, 22]));
    assert_eq!(alive(&table, &family.seen), vec![21, 22]);
}

#[test]
fn drops_a_member_whose_number_another_process_took() {
    let mut family = seen(&[(20, "20:01:00")]);
    // The provider ended, and a later process of its number leads a group of its own.
    let table =
        parse("  20 1 20 S Wed Dec  2 21:00:00 2026\n  50 20 20 S Wed Dec  2 21:00:01 2026\n");
    family.look(&table);
    assert_eq!(family.members, BTreeSet::new());
    assert!(alive(&table, &family.seen).is_empty());
}

#[test]
fn tells_only_what_a_finished_command_left_and_only_once() {
    let mut family = looked();
    let (found, tell) = family.sort_left(&commands(), Instant::now(), 10);
    // 53, which nobody can read, shares the kernel session of 51. A running command, even its
    // process without a parent, a daemon, Lervo's own, and another run's are not told.
    assert_eq!(tell, vec![51, 52, 53, 54]);
    assert_eq!((found.ended, found.outlived), (vec![], vec![]));
    assert_eq!(pids(&found.daemons), vec![60, 61]);
    let (found, tell) = family.sort_left(&commands(), Instant::now(), 10);
    assert_eq!((found, tell), (Left::default(), vec![]));
    // The running command's shell ends, and 23 stays behind it.
    let mut later = commands();
    later.remove(&21);
    later.remove(&22);
    assert_eq!(family.sort_left(&later, Instant::now(), 10).1, vec![23]);
}

#[test]
fn reports_what_ended_and_what_outlived_its_command_once() {
    let mut family = looked();
    let told = Instant::now();
    let mut named = commands();
    named.get_mut(&51).unwrap().program = "node".to_owned();
    family.sort_left(&named, told, 10);
    let mut later = commands();
    for pid in [51, 52, 53] {
        later.remove(&pid);
    }
    let (found, _) = family.sort_left(&later, told + Duration::from_secs(1), 10);
    // Each with its name, and with why it was told: nobody can read 52 and 53, which share its kernel session.
    let ended = |pid, name: &str, why| {
        let name = name.to_owned();
        (Program { pid, name }, why)
    };
    let of_50 = Why::Command(50);
    let all = [
        ended(51, "node", of_50),
        ended(52, "", Why::Shared),
        ended(53, "", Why::Shared),
    ];
    assert_eq!((found.ended, found.outlived), (all.to_vec(), vec![]));
    let (found, tell) = family.sort_left(&later, told + Duration::from_secs(6), 10);
    assert_eq!((found.ended, pids(&found.outlived)), (vec![], vec![54]));
    assert!(tell.is_empty());
    let (found, tell) = family.sort_left(&later, told + Duration::from_secs(7), 10);
    assert_eq!((found, tell), (Left::default(), vec![]));
    assert!(family.members.contains(&54), "its session still ends it");
}

#[test]
fn tells_one_nobody_can_read_when_it_was_seen_under_the_provider() {
    let text = "  20 10 20 S Wed Dec  2 20:01:00 2026\n  80 1 79 S Wed Dec  2 20:06:00 2026\n";
    let mut alone = table(text, "  20 LERVO_SESSION_TAG=ses_1:7\n");
    alone.get_mut(&80).unwrap().session = Some(79);
    let mut family = seen(&[(80, "20:06:00")]);
    assert_eq!(family.sort_left(&alone, Instant::now(), 10).1, vec![80]);
    // Without that look, or when a later process has its number, nobody can tell.
    let mut later = seen(&[(80, "19:00:00")]);
    assert!(later.sort_left(&alone, Instant::now(), 10).1.is_empty());
    let mut never = Family::of(&root(), None);
    assert!(never.sort_left(&alone, Instant::now(), 10).1.is_empty());
    assert_eq!(never.stays, BTreeMap::new());
}

#[test]
fn holds_what_may_be_a_running_commands_until_that_ends() {
    let mut family = Family::of(&root(), None);
    let (found, tell) = family.sort_left(&commands(), Instant::now(), 10);
    // No look saw the kernel session 50 under a command, and the command 21 still runs.
    // Nobody can read 52 and 53, which share that session.
    assert!(tell.is_empty());
    assert_eq!(pids(&found.unsure), vec![51, 52, 53, 54]);
    let (found, tell) = family.sort_left(&commands(), Instant::now(), 10);
    assert_eq!((found, tell), (Left::default(), vec![]));
    let mut later = commands();
    later.remove(&21);
    let (_, tell) = family.sort_left(&later, Instant::now(), 10);
    assert!([51, 52, 53, 54].iter().all(|pid| tell.contains(pid)));
}

#[test]
fn leaves_a_running_commands_server_whose_launcher_ended() {
    // 50 is a launcher that the command 21 started in a kernel session of its own.
    let mut during = before();
    during.get_mut(&50).unwrap().parent = 22;
    let mut family = Family::of(&root(), None);
    family.commands.note(&during, 20);
    let (found, tell) = family.sort_left(&commands(), Instant::now(), 10);
    assert_eq!((found.unsure, tell), (vec![], vec![]));
    let mut later = commands();
    later.remove(&21);
    let (_, tell) = family.sort_left(&later, Instant::now(), 10);
    assert!(tell.contains(&51));
}

/// `table` with 90, a tool server of the provider's in the provider's own kernel session.
fn beside_a_server(mut table: Table) -> Table {
    let mut server = table[&20].clone();
    server.parent = 20;
    table.insert(90, server);
    for command in [21, 22] {
        table.remove(&command);
    }
    table
}

#[test]
fn leaves_what_a_running_tool_server_started_through_a_launcher() {
    // 50 is a launcher the server 90 started in a kernel session of its own.
    let mut during = beside_a_server(before());
    during.get_mut(&50).unwrap().parent = 90;
    let mut family = Family::of(&root(), None);
    family.commands.note(&during, 20);
    let later = beside_a_server(commands());
    let (found, tell) = family.sort_left(&later, Instant::now(), 10);
    assert!(!tell.contains(&51) && !pids(&found.unsure).contains(&51));
    // The server ends, and what it started has nothing left to serve.
    let mut ended = later.clone();
    ended.remove(&90);
    let (_, tell) = family.sort_left(&ended, Instant::now(), 10);
    assert!(tell.contains(&51));
}

#[test]
fn holds_what_a_running_tool_server_may_have_started_unseen() {
    let mut family = Family::of(&root(), None);
    let (found, tell) = family.sort_left(&beside_a_server(commands()), Instant::now(), 10);
    assert!(tell.is_empty());
    assert_eq!(pids(&found.unsure), vec![23, 51, 52, 53, 54]);
}

#[test]
fn ends_what_a_command_left_while_a_tool_server_runs() {
    let mut family = Family::of(&root(), None);
    family.commands.note(&beside_a_server(before()), 20);
    let (_, tell) = family.sort_left(&beside_a_server(commands()), Instant::now(), 10);
    assert_eq!(tell, vec![51, 52, 53, 54]);
}

#[test]
fn ends_with_its_session_a_daemon_a_look_saw_under_the_provider() {
    let mut family = seen(&[(20, "20:01:00"), (60, "20:04:00")]);
    let (found, tell) = family.sort_left(&commands(), Instant::now(), 10);
    assert!(!tell.contains(&60), "a daemon is not told");
    assert!(pids(&found.daemons).contains(&60));
    assert!(alive(&commands(), &family.seen).contains(&60));
    let mut never = Family::of(&root(), None);
    never.sort_left(&commands(), Instant::now(), 10);
    assert!(!alive(&commands(), &never.seen).contains(&60));
}

#[test]
fn the_next_program_goes_on_from_what_the_last_one_found() {
    let mut last = looked();
    last.sort_left(&commands(), Instant::now(), 10);
    let mut next = Family::carried(&root(), last.carry().unwrap());
    assert_eq!(next.carry(), last.carry());
    // Nothing is told or reported again, not even 53, which nobody can read.
    let took_over = Instant::now();
    let (found, tell) = next.sort_left(&commands(), took_over, 10);
    assert_eq!((found, tell), (Left::default(), vec![]));
    let (found, _) = next.sort_left(&commands(), took_over + Duration::from_secs(6), 10);
    assert_eq!(pids(&found.outlived), vec![51, 52, 53, 54]);
    assert!(alive(&commands(), &next.seen).contains(&53));
}

#[test]
fn the_next_program_goes_on_from_a_record_without_reasons() {
    let mut last = looked();
    last.sort_left(&commands(), Instant::now(), 10);
    let mut record = serde_json::to_value(last.carry().unwrap()).unwrap();
    record.as_object_mut().unwrap().remove("reasons").unwrap();
    let mut next = Family::carried(&root(), serde_json::from_value(record).unwrap());
    let mut later = commands();
    later.remove(&51);
    let (found, _) = next.sort_left(&later, Instant::now(), 10);
    let nameless = Program {
        pid: 51,
        name: String::new(),
    };
    assert_eq!(found.ended, vec![(nameless, Why::Unrecorded)]);
}

#[test]
fn the_next_program_takes_no_later_process_for_one_the_last_one_saw() {
    let last = seen(&[(20, "20:01:00"), (51, "19:00:00")]);
    let next = Family::carried(&root(), last.carry().unwrap());
    assert_eq!(alive(&commands(), &next.seen), vec![20]);
}

/// Two providers in the kernel session of a session host whose leader ended: 20, which left 92,
/// and 90, whose program 91 nobody can read.
const SHARED: &str = "\
  20 10 20 S Wed Dec  2 20:01:00 2026
  90 10 90 S Wed Dec  2 20:01:00 2026
  91 90 90 S Wed Dec  2 20:02:00 2026
  92 1 92 S Wed Dec  2 20:02:00 2026
";

#[test]
fn leaves_another_sessions_program_in_the_kernel_session_all_providers_share() {
    let environments = "  20 LERVO_SESSION_TAG=ses_1:7
  90 LERVO_SESSION_TAG=ses_2:7
  92 LERVO_SESSION_TAG=ses_1:7
";
    let mut shared = table(SHARED, environments);
    for process in shared.values_mut() {
        process.session = Some(9);
    }
    let mut family = Family::of(&root(), None);
    let (_, tell) = family.sort_left(&shared, Instant::now(), 10);
    assert_eq!(tell, vec![92]);
    assert!(
        !family.seen.contains_key(&91),
        "its session ends it neither"
    );

    // While a command of 20 runs, 92 may be its, and 91 is still nobody's of this run.
    let mut busy = shared.clone();
    let mut command = busy[&20].clone();
    (command.parent, command.group, command.session) = (20, 21, Some(21));
    busy.insert(21, command);
    let mut family = Family::of(&root(), None);
    let (found, tell) = family.sort_left(&busy, Instant::now(), 10);
    assert_eq!((pids(&found.unsure), tell), (vec![92], vec![]));
}
