//! What the stamps of the installed file say, check by check, with no program started.

use std::time::Duration;

use tokio::time::Instant;

use super::super::{MOST_ASKS, SETTLED, Watching, stamp};

#[test]
fn finds_another_file_only_once_it_has_stood_unchanged() {
    let directory = tempfile::tempdir().unwrap();
    let first = directory.path().join("first");
    let second = directory.path().join("second");
    std::fs::write(&first, "a").unwrap();
    std::fs::write(&second, "b").unwrap();
    let (first, second) = (stamp(&first), stamp(&second));
    let settled = Duration::from_secs(60);
    let start = Instant::now();
    let mut watching = Watching {
        known: first.clone(),
        other: None,
        silent: 0,
    };
    assert_eq!(
        watching.observe(first.clone(), start, settled),
        None,
        "the known file"
    );
    assert_eq!(
        watching.observe(second.clone(), start, settled),
        None,
        "first seen"
    );
    let early = start + settled - Duration::from_millis(1);
    assert_eq!(watching.observe(second.clone(), early, settled), None);
    assert_eq!(
        watching.observe(second.clone(), start + settled, settled),
        second
    );
    assert_eq!(
        watching.observe(None, start + settled, settled),
        None,
        "gone"
    );
    assert_eq!(
        watching.observe(second.clone(), start + settled * 2, settled),
        None,
        "counts again from when it came back"
    );
    let mut unstamped = Watching {
        known: None,
        other: None,
        silent: 0,
    };
    for at in [start, start + settled * 2] {
        assert_eq!(unstamped.observe(second.clone(), at, settled), None);
    }
}

/// The asks belong to one installed file: the next one gets all of its own.
#[test]
fn counts_the_unanswered_asks_of_another_install_from_the_start() {
    let directory = tempfile::tempdir().unwrap();
    let [known, silent, next] = ["known", "silent", "next"].map(|name| {
        let path = directory.path().join(name);
        std::fs::write(&path, name).unwrap();
        stamp(&path)
    });
    let now = Instant::now();
    let mut watching = Watching {
        known,
        other: None,
        silent: 0,
    };
    for install in [silent, next] {
        assert_eq!(watching.observe(install, now, SETTLED), None, "first seen");
        for asked in 1..MOST_ASKS {
            assert!(watching.ask_again(now), "asked {asked} times");
        }
    }
    assert!(!watching.ask_again(now), "asked for the last time");
}
