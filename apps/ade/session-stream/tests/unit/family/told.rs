use std::process::Command;
use std::time::{Duration, Instant};

use super::told_until;

/// A shell that runs `script`.
fn shell(script: &str) -> Command {
    let mut shell = Command::new("/bin/sh");
    shell.args(["-c", script]);
    shell
}

#[test]
fn hears_a_program_out_that_failed_before_its_time() {
    let until = Instant::now() + Duration::from_secs(30);
    let told = told_until(&mut shell("echo p7; sleep 0.2; echo f0; exit 1"), until);
    assert_eq!(told.unwrap(), "p7\nf0\n");
}

#[test]
fn is_told_nothing_by_a_program_that_does_not_end_in_time() {
    let started = Instant::now();
    let until = started + Duration::from_millis(300);
    assert_eq!(
        told_until(&mut shell("echo p7; exec sleep 60"), until),
        None
    );
    assert!(Instant::now() >= until);
    assert!(started.elapsed() < Duration::from_secs(30));
}
