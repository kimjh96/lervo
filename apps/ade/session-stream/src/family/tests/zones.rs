//! What the host's time zone, which its user may change, does to what is known of a family. A
//! process reads its zone when it starts, so a scene in another zone is another run of this test
//! program: one of the ignored tests here, about a process the test that runs it started.

use std::collections::BTreeMap;
use std::process::{Child, Command};

use serde_json::{Value, json};

use super::super::table::{Zone, processes, starts};
use super::super::{CarriedFamily, Root, alive};

const SEOUL: &str = "Asia/Seoul";
const PAGO_PAGO: &str = "Pacific/Pago_Pago";
/// Tells an ignored test which process it is about.
const ABOUT: &str = "LERVO_TEST_PROCESS";
/// Before each start time that an ignored test prints.
const SAYS: &str = "start in ";

/// A program that runs until the test is over, a failed one included.
struct Running(Child);

impl Running {
    fn start() -> Self {
        Self(Command::new("/bin/sleep").arg("60").spawn().unwrap())
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Runs the ignored test `name` about `process` on a host whose zone is `zone`, and gives what it
/// printed.
fn on_a_host_in(zone: &str, name: &str, process: &Running) -> String {
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--ignored", "--exact", "--nocapture"])
        .arg(format!("family::tests::zones::{name}"))
        .env("TZ", zone)
        .env(ABOUT, process.0.id().to_string())
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
    assert!(output.status.success(), "{text}");
    assert!(text.contains(" 1 passed"), "{text}");
    text
}

fn about() -> u32 {
    std::env::var(ABOUT).unwrap().parse().unwrap()
}

/// The start times `prints_when_a_process_started` printed on a host in `zone`: the one a look
/// keeps, and the one in the host's zone, which an earlier version kept.
fn kept_in(zone: &str, process: &Running) -> [String; 2] {
    let text = on_a_host_in(zone, "prints_when_a_process_started", process);
    [Zone::Utc, Zone::Host].map(|kept| {
        let says = format!("{SAYS}{kept:?}: ");
        let start = text.split_once(&says).unwrap().1.lines().next();
        start.unwrap().to_owned()
    })
}

#[test]
#[ignore = "kept_in runs it in another zone"]
fn prints_when_a_process_started() {
    let looked = processes().unwrap()[&about()].started.clone();
    println!("\n{SAYS}{:?}: {looked}", Zone::Utc);
    let host = &starts(Zone::Host).unwrap()[&about()];
    println!("{SAYS}{:?}: {host}", Zone::Host);
}

#[test]
fn a_program_that_runs_stays_the_same_one_when_the_host_changes_its_zone() {
    let program = Running::start();
    let [before, shown_before] = kept_in(SEOUL, &program);
    let [after, shown_after] = kept_in(PAGO_PAGO, &program);
    assert_ne!(shown_before, shown_after, "the zone changed");
    assert_eq!(before, after);
    let pid = program.0.id();
    let seen = BTreeMap::from([(pid, before)]);
    assert_eq!(alive(&processes().unwrap(), &seen), vec![pid]);
}

/// The record an earlier version leaves of the provider `pid`, which started at `started`, and of a
/// kernel session that a look saw under it and under a child of it that ended.
fn earlier_record(pid: u32, started: &str) -> Value {
    let programs = json!({ pid.to_string(): started });
    let children = json!({ pid.to_string(): started, "1": "Wed Dec 2 20:00:00 2026" });
    json!({
        "seen": programs, "told": programs, "reasons": {}, "stays": programs, "unsure": programs,
        "commands": { "50": children },
    })
}

/// What a program that takes up the provider `pid` knows from `record`.
fn read(pid: u32, record: &Value) -> Option<Value> {
    let run = "ses_1:7".to_owned();
    let record: CarriedFamily = serde_json::from_str(&record.to_string()).unwrap();
    let read = record.from_host_zone(&Root { pid, run })?;
    Some(serde_json::to_value(read).unwrap())
}

#[test]
#[ignore = "goes_on_from_the_record_of_an_earlier_version runs it in another zone"]
fn reads_the_record_of_an_earlier_version() {
    let pid = about();
    let started = starts(Zone::Host).unwrap()[&pid].clone();
    let in_utc = &starts(Zone::Utc).unwrap()[&pid];
    assert_ne!(&started, in_utc, "the host is not in UTC");
    let read = read(pid, &earlier_record(pid, &started));
    assert_eq!(read, Some(earlier_record(pid, in_utc)));
}

#[test]
fn goes_on_from_the_record_of_an_earlier_version() {
    on_a_host_in(
        SEOUL,
        "reads_the_record_of_an_earlier_version",
        &Running::start(),
    );
}

#[test]
fn takes_nothing_from_an_earlier_record_of_another_zone() {
    let program = Running::start();
    let pid = program.0.id();
    let here = starts(Zone::Host).unwrap()[&pid].clone();
    let other = [SEOUL, PAGO_PAGO].map(|zone| kept_in(zone, &program)[1].clone());
    let other = other.iter().find(|start| **start != here).unwrap();
    assert_eq!(read(pid, &earlier_record(pid, other)), None);
}
