//! How a test acts while the stand-in resident process holds an answer.

use std::path::Path;
use std::time::Duration;

/// Runs `change` while the stand-in process holds the "slow" it was sent, then lets it answer.
/// `starts` is the stand-in's file of starts. No length of time decides which comes first, so a
/// busy machine changes nothing.
pub async fn while_slow_waits(starts: &Path, change: impl Future<Output = ()>) {
    let asked = starts.with_extension("asked");
    let wait = async {
        while !asked.exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    let sent = tokio::time::timeout(Duration::from_secs(30), wait).await;
    assert!(sent.is_ok(), "the stand-in was not sent \"slow\"");
    change.await;
    std::fs::write(starts.with_extension("answer"), "").unwrap();
}
