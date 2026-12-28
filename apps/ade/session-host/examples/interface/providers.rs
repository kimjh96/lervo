//! The scripted providers, which are this example itself: `emit` streams and `echo` answers each
//! reply, both over the line protocol the scripted decoder reads.

use std::collections::VecDeque;
use std::io::{BufRead, Write};
use std::process::ExitCode;
use std::sync::mpsc::RecvTimeoutError;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Deltas the streaming provider writes after each reply, one every `STREAM_INTERVAL`.
const STREAM_DELTAS: u32 = 1_000;
const STREAM_INTERVAL: Duration = Duration::from_millis(2);
/// The line that ends a scripted provider's turn.
pub const TURN_END: &str = "\u{1e}end";
/// The line the scripted decoder writes to stop a turn.
pub const STOP_LINE: &str = "\u{1e}stop";
/// A reply that starts with this word streams slowly until it is stopped, for checking Stop.
const SLOW_REPLY: &str = "slow";
/// Lines a slow reply writes at most, one every `SLOW_INTERVAL`.
const SLOW_LINES: u32 = 600;
const SLOW_INTERVAL: Duration = Duration::from_millis(150);
/// Lines in each paragraph of a slow reply; an empty line ends one.
const SLOW_PARAGRAPH: u32 = 4;

fn now_us() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_micros())
}

/// The echoing provider. It answers each reply with the reply itself. A reply that starts with
/// `slow` writes a line every `SLOW_INTERVAL` instead, in paragraphs, until the stop line arrives,
/// so Stop and a long reply that grows can be checked in the real window.
pub fn echo() -> ExitCode {
    let (sender, lines) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            if sender.send(line).is_err() {
                break;
            }
        }
    });
    let mut out = std::io::stdout().lock();
    let mut queued = VecDeque::new();
    loop {
        let line = match queued.pop_front() {
            Some(line) => line,
            None => match lines.recv() {
                Ok(line) => line,
                Err(_) => return ExitCode::SUCCESS,
            },
        };
        if line == STOP_LINE {
            continue;
        }
        if !line.starts_with(SLOW_REPLY) {
            if writeln!(out, "{line}\n{TURN_END}")
                .and_then(|()| out.flush())
                .is_err()
            {
                return ExitCode::FAILURE;
            }
            continue;
        }
        for written in 0..SLOW_LINES {
            match lines.recv_timeout(SLOW_INTERVAL) {
                Ok(next) if next == STOP_LINE => break,
                Ok(next) => queued.push_back(next),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return ExitCode::SUCCESS,
            }
            let gap = if (written + 1) % SLOW_PARAGRAPH == 0 {
                "\n"
            } else {
                ""
            };
            if writeln!(out, "Line {written} of a slow reply.{gap}")
                .and_then(|()| out.flush())
                .is_err()
            {
                return ExitCode::FAILURE;
            }
        }
        if writeln!(out, "{TURN_END}")
            .and_then(|()| out.flush())
            .is_err()
        {
            return ExitCode::FAILURE;
        }
    }
}

/// The streaming provider. After each line on stdin it writes `STREAM_DELTAS` lines on a fixed
/// schedule, each starting with `t` and the microseconds since the epoch when it was written,
/// then the turn-end line.
pub fn emit() -> ExitCode {
    let mut out = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        if line.is_err() {
            return ExitCode::FAILURE;
        }
        let started = Instant::now();
        for delta in 0..STREAM_DELTAS {
            let due = started + STREAM_INTERVAL * delta;
            if let Some(wait) = due.checked_duration_since(Instant::now()) {
                std::thread::sleep(wait);
            }
            if writeln!(out, "t{} streamed text for the interface", now_us())
                .and_then(|()| out.flush())
                .is_err()
            {
                return ExitCode::FAILURE;
            }
        }
        if writeln!(out, "{TURN_END}")
            .and_then(|()| out.flush())
            .is_err()
        {
            return ExitCode::FAILURE;
        }
    }
    ExitCode::SUCCESS
}
