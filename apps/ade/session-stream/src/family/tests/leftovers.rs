//! What the provider's finished commands left: what is told to end, held back, and reported.

use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};

use super::super::table::{Mark, Table, read_environment};
use super::super::{Family, Left, Program, Root, Why, alive};
use super::{before, commands, looked, pids, root, seen, table};

fn held(found: &Left) -> Vec<(u32, Option<u32>)> {
    let held = found.held.iter();
    held.map(|(program, child)| (program.pid, *child)).collect()
}

#[test]
fn tells_only_what_a_finished_command_left_and_only_once() {
    let mut family = looked();
    let (found, tell) = family.sort_left(&commands(), Instant::now(), 10);
    // 53, which nobody can read, shares the kernel session of 51. A running command, even its
    // process without a parent, a daemon, Lervo's own, and another run's are not told. Neither is
    // 52, which 51 started: whether 51 outlives its command is not known yet.
    assert_eq!(tell, vec![51, 53, 54]);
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
    // Each with its name, and with why it was told, also 53, which nobody can read. 52 ended with
    // the program that started it and was not told.
    let ended = |pid, name: &str, why| {
        let name = name.to_owned();
        (Program { pid, name }, why)
    };
    let of_50 = Why::Command(50);
    let all = [ended(51, "node", of_50), ended(53, "", of_50)];
    assert_eq!((found.ended, found.outlived), (all.to_vec(), vec![]));
    let (found, tell) = family.sort_left(&later, told + Duration::from_secs(6), 10);
    assert_eq!((found.ended, pids(&found.outlived)), (vec![], vec![54]));
    assert!(tell.is_empty());
    let (found, tell) = family.sort_left(&later, told + Duration::from_secs(7), 10);
    assert_eq!((found, tell), (Left::default(), vec![]));
    assert!(family.members.contains(&54), "its session still ends it");
}

#[test]
fn tells_one_nobody_can_read_that_shares_an_unseen_kernel_session() {
    // No look saw the kernel session 50, and nothing runs under the provider any more.
    let mut family = Family::of(&root(), None);
    let mut left = commands();
    left.remove(&21);
    left.remove(&22);
    let (_, tell) = family.sort_left(&left, Instant::now(), 10);
    assert!(tell.contains(&51) && tell.contains(&53));
    left.retain(|pid, _| ![51, 52, 53].contains(pid));
    let (found, _) = family.sort_left(&left, Instant::now(), 10);
    let why: Vec<Why> = found.ended.iter().map(|(_, why)| *why).collect();
    assert_eq!(why, [Why::Alone, Why::Shared]);
}

#[test]
fn keeps_what_a_program_that_outlived_its_command_started_until_that_ends() {
    let mut family = looked();
    let told = Instant::now();
    family.sort_left(&commands(), told, 10);
    // 51 ran on, as after nohup, and starts 55, which would end at a hangup.
    let mut later = commands();
    let mut next = later[&51].clone();
    next.parent = 51;
    later.insert(55, next);
    let (found, tell) = family.sort_left(&later, told + Duration::from_secs(1), 10);
    assert_eq!((found, tell), (Left::default(), vec![]));
    let (found, tell) = family.sort_left(&later, told + Duration::from_secs(6), 10);
    assert!(tell.is_empty() && pids(&found.outlived).contains(&51));
    assert_eq!(held(&found), [(52, Some(51)), (55, Some(51))]);
    assert!(family.members.contains(&55), "its session still ends it");
    // 51 ends, and nothing that runs started the two any more.
    later.remove(&51);
    for pid in [52, 55] {
        later.get_mut(&pid).unwrap().parent = 1;
    }
    let (_, tell) = family.sort_left(&later, told + Duration::from_secs(7), 10);
    assert_eq!(tell, vec![52, 55]);
}

#[test]
fn takes_none_that_is_just_ending_for_a_daemon() {
    let mut family = looked();
    family.sort_left(&commands(), Instant::now(), 10);
    let mut ending = commands();
    ending.get_mut(&51).unwrap().session = None;
    let (found, _) = family.sort_left(&ending, Instant::now(), 10);
    assert_eq!(found, Left::default());
    ending.remove(&51);
    let (found, _) = family.sort_left(&ending, Instant::now(), 10);
    assert_eq!(found.ended.len(), 1);
}

/// `table` with 55, what is left in the kernel session 50 of a program that a command started
/// without the conversation's variables, and 56, one of the system's own that 55 left.
fn with_a_clean_environment(mut table: Table) -> Table {
    for pid in [51, 52, 53, 54, 70] {
        table.remove(&pid);
    }
    let mut clean = table[&21].clone();
    (clean.parent, clean.group, clean.session) = (1, 50, Some(50));
    table.insert(56, clean.clone());
    read_environment(&mut clean, &[], &["HOME=/h"]);
    table.insert(55, clean);
    table
}

#[test]
fn tells_what_a_command_left_without_the_runs_name() {
    let mut family = looked();
    let left = with_a_clean_environment(commands());
    let (_, tell) = family.sort_left(&left, Instant::now(), 10);
    assert_eq!(tell, vec![55, 56]);
    let mut gone = left.clone();
    gone.remove(&55);
    let (found, _) = family.sort_left(&gone, Instant::now(), 10);
    assert_eq!(found.ended[0].1, Why::Command(50));
    assert!(
        alive(&gone, &family.seen).contains(&56),
        "its session ends it"
    );
    // Without a look at the command, nobody can tell whose they are.
    let mut never = Family::of(&root(), None);
    let (found, tell) = never.sort_left(&left, Instant::now(), 10);
    assert!(tell.is_empty() && held(&found).is_empty());
}

#[test]
fn holds_what_a_running_command_left_without_the_runs_name() {
    // 50 is a launcher that the command 21 started in a kernel session of its own.
    let mut during = before();
    during.get_mut(&50).unwrap().parent = 22;
    let mut family = Family::of(&root(), None);
    family.commands.note(&during, &BTreeSet::from([20]));
    let left = with_a_clean_environment(commands());
    let (found, tell) = family.sort_left(&left, Instant::now(), 10);
    assert!(tell.is_empty());
    assert_eq!(held(&found), [(55, Some(21)), (56, Some(21))]);
    assert!(
        alive(&left, &family.seen).contains(&55),
        "its session ends it"
    );
}

#[test]
fn never_tells_a_program_that_names_another_run() {
    let mut family = looked();
    let mut left = with_a_clean_environment(commands());
    left.get_mut(&55).unwrap().run = Some("ses_2:7".to_owned());
    let (_, tell) = family.sort_left(&left, Instant::now(), 10);
    assert!(!tell.contains(&55) && !family.seen.contains_key(&55));
}

#[test]
fn never_tells_what_a_program_of_lervos_own_left() {
    // The kernel session 50 is one that Lervo runs behind the session, which a hook started.
    let mut during = before();
    during.retain(|pid, process| *pid == 50 || process.session != Some(50));
    let mut marked = during.clone();
    marked.get_mut(&50).unwrap().mark = Mark::Background;
    let left = with_a_clean_environment(commands());
    // A look may see the program before its mark is there; the next one makes up for it.
    for looks in [vec![&marked], vec![&during, &marked]] {
        let mut family = Family::of(&root(), None);
        for look in looks {
            family.commands.note(look, &BTreeSet::from([20]));
        }
        let (found, tell) = family.sort_left(&left, Instant::now(), 10);
        assert!(tell.is_empty() && held(&found).is_empty());
    }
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
    assert_eq!(held(&found), [51, 52, 53, 54].map(|pid| (pid, None)));
    let (found, tell) = family.sort_left(&commands(), Instant::now(), 10);
    assert_eq!((found, tell), (Left::default(), vec![]));
    let mut later = commands();
    later.remove(&21);
    let (_, tell) = family.sort_left(&later, Instant::now(), 10);
    assert!([51, 53, 54].iter().all(|pid| tell.contains(pid)));
}

#[test]
fn leaves_a_running_commands_server_whose_launcher_ended() {
    // 50 is a launcher that the command 21 started in a kernel session of its own.
    let mut during = before();
    during.get_mut(&50).unwrap().parent = 22;
    let mut family = Family::of(&root(), None);
    family.commands.note(&during, &BTreeSet::from([20]));
    let (found, tell) = family.sort_left(&commands(), Instant::now(), 10);
    assert!(tell.is_empty());
    assert_eq!(
        held(&found)[0],
        (51, Some(21)),
        "the log says what it waits for"
    );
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
    family.commands.note(&during, &BTreeSet::from([20]));
    let later = beside_a_server(commands());
    let (found, tell) = family.sort_left(&later, Instant::now(), 10);
    assert!(!tell.contains(&51) && held(&found).contains(&(51, Some(90))));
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
    assert_eq!(held(&found), [23, 51, 52, 53, 54].map(|pid| (pid, None)));
}

#[test]
fn ends_what_a_command_left_while_a_tool_server_runs() {
    let mut family = Family::of(&root(), None);
    family
        .commands
        .note(&beside_a_server(before()), &BTreeSet::from([20]));
    let (_, tell) = family.sort_left(&beside_a_server(commands()), Instant::now(), 10);
    assert_eq!(tell, vec![51, 53, 54]);
}

/// `table` with 19, a wrapper that only runs the provider 20 and stays.
fn behind_a_wrapper(mut table: Table) -> (Table, Root) {
    let wrapper = table[&20].clone();
    table.insert(19, wrapper);
    table.get_mut(&20).unwrap().parent = 19;
    (table, Root { pid: 19, ..root() })
}

#[test]
fn tells_what_a_command_left_behind_a_wrapper_and_keeps_a_servers() {
    // A launcher of the server 90 leads the kernel session 60, as the command's shell leads 50.
    let mut during = beside_a_server(before());
    during.get_mut(&60).unwrap().parent = 90;
    let (during, root) = behind_a_wrapper(during);
    let mut later = beside_a_server(commands());
    later.get_mut(&61).unwrap().parent = 1;
    later.remove(&60);
    let (later, _) = behind_a_wrapper(later);
    let mut family = Family::of(&root, None);
    family.provider_is = BTreeSet::from([19, 20]);
    family.commands.note(&during, &family.provider_is);
    let (found, tell) = family.sort_left(&later, Instant::now(), 10);
    assert_eq!(tell, vec![51, 53, 54]);
    assert!(held(&found).contains(&(61, Some(90))));
    // When nobody can tell the wrapper from the provider, the log says what everything waits for.
    let mut untold = Family::of(&root, None);
    untold.commands.note(&during, &untold.provider_is);
    let (found, tell) = untold.sort_left(&later, Instant::now(), 10);
    assert!(tell.is_empty() && held(&found).contains(&(51, Some(20))));
    // What that look noted does not hold a program once a later look can tell and saw its command.
    untold.provider_is = BTreeSet::from([19, 20]);
    untold.commands.note(&during, &untold.provider_is);
    let (_, tell) = untold.sort_left(&later, Instant::now(), 10);
    assert!(tell.contains(&51));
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
    assert_eq!((held(&found), tell), (vec![(92, None)], vec![]));
}
