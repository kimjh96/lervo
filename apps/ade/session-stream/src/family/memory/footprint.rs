//! What the system says that processes take together, compressed memory included. It may take
//! seconds to answer, and what it does not tell is unknown.

use std::collections::BTreeSet;
#[cfg(any(target_os = "macos", test))]
use std::time::Duration;

/// The system's program that tells what processes take, compressed memory included.
#[cfg(target_os = "macos")]
const FOOTPRINT: &str = "/usr/bin/footprint";
/// How long that program may take. What it did not tell by then is unknown. On a busy Mac it took
/// up to 5.04 s (1,772 measures, 2026-12-25), and one that is stopped early starts over at the next
/// look, so a deadline below what it needs would leave a command unjudged for as long as it runs.
#[cfg(any(target_os = "macos", test))]
const MEASURE_DEADLINE: Duration = Duration::from_secs(10);

/// The system's own measure of `members`. Asking the kernel directly would take unsafe code,
/// which this workspace forbids.
#[cfg(target_os = "macos")]
pub(super) fn footprint(members: &BTreeSet<u32>) -> Option<u64> {
    let named = |pid: &u32| ["-p".to_owned(), pid.to_string()];
    let mut measure = std::process::Command::new(FOOTPRINT);
    measure
        .args(["-f", "bytes", "--noCategories"])
        .args(members.iter().flat_map(named));
    parse_footprint(&told_within(&mut measure, MEASURE_DEADLINE)?)
}

/// What `program` writes until it ends, or `None` when it takes longer than `deadline`. It is
/// stopped then.
#[cfg(any(target_os = "macos", test))]
fn told_within(program: &mut std::process::Command, deadline: Duration) -> Option<String> {
    use std::io::Read;
    use std::process::Stdio;
    use std::sync::mpsc;

    let mut running = program
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let (told, text) = mpsc::channel();
    if let Some(mut output) = running.stdout.take() {
        std::thread::spawn(move || {
            let mut text = String::new();
            if output.read_to_string(&mut text).is_ok() {
                let _ = told.send(text);
            }
        });
    }
    let text = text.recv_timeout(deadline);
    let _ = running.kill();
    let _ = running.wait();
    text.ok()
}

/// The kernel's own measure of `members`: the share of each in the memory it maps, what is in swap
/// included. One that ended or belongs to another user has none.
#[cfg(target_os = "linux")]
pub(super) fn footprint(members: &BTreeSet<u32>) -> Option<u64> {
    let shares = members.iter().filter_map(|pid| {
        let text = std::fs::read_to_string(format!("/proc/{pid}/smaps_rollup")).ok()?;
        parse_share(&text)
    });
    shares.reduce(|sum, share| sum + share)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(super) fn footprint(_members: &BTreeSet<u32>) -> Option<u64> {
    None
}

/// The bytes a `smaps_rollup` tells as the share of its process.
#[cfg(any(target_os = "linux", test))]
fn parse_share(text: &str) -> Option<u64> {
    let told = |name: &str| {
        let rest = text.lines().find_map(|line| line.strip_prefix(name))?;
        rest.split_whitespace().next()?.parse::<u64>().ok()
    };
    Some((told("Pss:")? + told("SwapPss:").unwrap_or(0)) * 1024)
}

/// The bytes `footprint -f bytes --noCategories` tells: its summary of several processes, which
/// counts shared memory once, or the line of the only one.
#[cfg(any(target_os = "macos", test))]
fn parse_footprint(text: &str) -> Option<u64> {
    let told = |name: &str| {
        text.lines().find_map(|line| {
            let (before, bytes) = line.split_once("Footprint: ")?;
            let bytes = bytes.split_whitespace().next()?.parse::<u64>().ok()?;
            before.trim_end().ends_with(name).then_some(bytes)
        })
    };
    told("Summary").or_else(|| told(""))
}

#[cfg(test)]
mod tests;
