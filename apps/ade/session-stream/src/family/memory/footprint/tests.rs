// A failing setup step should stop the test at once, so this test module may unwrap.
#![allow(clippy::unwrap_used)]

use std::process::Command;
use std::time::{Duration, Instant};

use super::{MEASURE_DEADLINE, parse_footprint, parse_share, told_within};

#[test]
fn reads_the_summary_of_several_processes_and_the_line_of_one() {
    let one = "Python [7]: 64-bit    Footprint: 200 B (16384 bytes per page)\n\
               Auxiliary data:\n    phys_footprint: 210 B\n";
    assert_eq!(parse_footprint(one), Some(200));
    let two = format!("{one}{one}\nSummary Footprint: 300 B\n");
    assert_eq!(parse_footprint(&two), Some(300));
    assert_eq!(parse_footprint("footprint: Unable to find pid"), None);
}

/// A shell that runs `script`.
fn shell(script: &str) -> Command {
    let mut shell = Command::new("/bin/sh");
    shell.args(["-c", script]);
    shell
}

#[test]
fn waits_for_a_measure_as_slow_as_the_slowest_seen_on_a_busy_mac() {
    let mut measure = shell("sleep 5.04; echo 'Summary Footprint: 300 B'");
    let told = told_within(&mut measure, MEASURE_DEADLINE).unwrap();
    assert_eq!(parse_footprint(&told), Some(300));
}

#[test]
fn stops_waiting_for_a_measure_that_does_not_end() {
    let started = Instant::now();
    let mut measure = shell("exec sleep 60");
    assert_eq!(told_within(&mut measure, Duration::from_millis(100)), None);
    assert!(started.elapsed() < Duration::from_secs(30));
}

#[test]
fn reads_the_share_of_a_process_with_what_is_in_swap() {
    let told = "Rss:  900 kB\nPss:  300 kB\nPss_Anon:  200 kB\nSwap:  90 kB\nSwapPss:  50 kB\n";
    assert_eq!(parse_share(told), Some(350 * 1024));
    assert_eq!(parse_share(""), None);
}
