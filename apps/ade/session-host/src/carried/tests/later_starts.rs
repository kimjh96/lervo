//! What a later start of the session finishes: a carry that failed, stopped, or was left to the
//! session its lane rotated to.

use super::*;

/// What the next start of `session` carries, as a start whose launch names no `continues` would.
fn next_start(root: &Path, session: &str) -> Option<String> {
    let continues = resolve(root, session, None).unwrap()?;
    carry(root, session, &continues).unwrap();
    Some(continues)
}

#[test]
fn a_later_start_that_names_nothing_makes_the_carry_a_failed_start_left() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    index(&earlier, &["before the bound"]);
    let obstacle = earlier.join("carried.ses_2.staged");
    fs::create_dir(&obstacle).unwrap();
    let first = resolve(root.path(), "ses_2", Some("ses_1")).unwrap();
    assert_eq!(first.as_deref(), Some("ses_1"));
    assert!(carry(root.path(), "ses_2", "ses_1").is_err());
    assert_eq!(
        awaited(root.path()).unwrap(),
        ["ses_1", "ses_2.carrying", "ses_2.replaced"]
    );

    fs::remove_dir(&obstacle).unwrap();
    assert_eq!(next_start(root.path(), "ses_2").as_deref(), Some("ses_1"));
    let directory = root.path().join("ses_2");
    assert_eq!(texts_in(&directory), named(&["before the bound"]));
    assert_eq!(next_start(root.path(), "ses_2"), None);
    assert!(awaited(root.path()).unwrap().is_empty());
}

#[test]
fn a_join_that_stopped_before_removing_the_earlier_index_removes_it_on_the_next_start() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    index(&earlier, &["earlier"]);
    resolve(root.path(), "ses_2", Some("ses_1")).unwrap();
    // The joined index took the session's place; the earlier one was not removed yet.
    let directory = root.path().join("ses_2");
    index(&directory, &["earlier", "own"]);
    mark(&directory, &from_first(1).unwrap()).unwrap();

    assert_eq!(next_start(root.path(), "ses_2").as_deref(), Some("ses_1"));
    assert!(!earlier.exists());
    assert_eq!(texts_in(&directory), named(&["earlier", "own"]));
    assert_eq!(next_start(root.path(), "ses_2"), None);
}

#[test]
fn a_swap_that_failed_after_its_first_rename_keeps_the_joined_index() {
    let root = tempfile::tempdir().unwrap();
    resolve(root.path(), "ses_2", Some("ses_1")).unwrap();
    let staging = root.path().join("ses_2.carrying");
    index(&staging, &["earlier", "own"]);
    crate::carried::mark_as(&staging, "ses_2".as_ref(), &from_first(1).unwrap()).unwrap();
    index(&root.path().join("ses_2.replaced"), &["own"]);
    // The session started on a fresh index rebuilt from its own transcript.
    let directory = root.path().join("ses_2");
    index(&directory, &["own"]);

    next_start(root.path(), "ses_2");
    assert_eq!(texts_in(&directory), named(&["earlier", "own"]));
    assert_eq!(carried(&directory).unwrap(), from_first(1));
    assert!(awaited(root.path()).unwrap().is_empty());
}

#[test]
fn a_join_keeps_the_items_before_a_damaged_part_of_the_earlier_index() {
    let root = tempfile::tempdir().unwrap();
    let earlier = root.path().join("ses_1");
    let all: Vec<String> = (0..ITEMS_PER_SEGMENT + 2)
        .map(|at| format!("earlier {at}"))
        .collect();
    index(
        &earlier,
        &all.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    let segment = earlier.join("0000000000000000.seg");
    let length = fs::metadata(&segment).unwrap().len();
    let file = OpenOptions::new().write(true).open(&segment).unwrap();
    file.set_len(length / 2).unwrap();
    let directory = root.path().join("ses_2");
    index(&directory, &["own"]);

    carry(root.path(), "ses_2", "ses_1").unwrap();
    let joined = texts_in(&directory);
    let count = carried(&directory).unwrap().unwrap().count;
    assert_eq!(count, joined.len() as u64 - 1);
    let kept = usize::try_from(count).unwrap() - 2;
    assert!(kept > 1 && kept < all.len() - 2);
    assert_eq!(joined[kept - 1].0, format!("earlier {}", kept - 1));
    assert_eq!(joined[kept].0, format!("earlier {ITEMS_PER_SEGMENT}"));
    assert_eq!(joined[joined.len() - 1].0, "own");
}

/// Makes the carries a start of `session` makes, oldest first, as the session host does, and
/// drops a carry before the last whose earlier session left no index.
fn rotated_start(root: &Path, session: &str, continues: &str) {
    resolve(root, session, Some(continues)).unwrap();
    let links = chain(root, session, continues).unwrap();
    let last = links.len() - 1;
    for (at, (later, earlier)) in links.iter().enumerate() {
        if !carry(root, later, earlier).unwrap() && at < last {
            forget(root, later).unwrap();
        }
    }
}

#[test]
fn a_session_that_rotated_before_its_carry_finished_hands_it_to_the_next() {
    let root = tempfile::tempdir().unwrap();
    let first = root.path().join("ses_1");
    index(&first, &["first"]);
    let obstacle = first.join("carried.ses_2.staged");
    fs::create_dir(&obstacle).unwrap();
    resolve(root.path(), "ses_2", Some("ses_1")).unwrap();
    assert!(carry(root.path(), "ses_2", "ses_1").is_err());
    index(&root.path().join("ses_2"), &["second"]);
    fs::remove_dir(&obstacle).unwrap();

    // The second session never starts again: its lane rotates to a third.
    rotated_start(root.path(), "ses_3", "ses_2");
    let directory = root.path().join("ses_3");
    assert_eq!(texts_in(&directory), named(&["first", "second"]));
    let whole = Carried {
        from: "ses_2".to_owned(),
        count: 2,
    };
    assert_eq!(carried(&directory).unwrap(), Some(whole));
    assert!(!first.exists());
    assert!(!root.path().join("ses_2").exists());
    assert!(awaited(root.path()).unwrap().is_empty());
}

#[test]
fn a_rotated_carry_whose_earlier_session_left_no_index_is_dropped() {
    let root = tempfile::tempdir().unwrap();
    resolve(root.path(), "ses_2", Some("ses_1")).unwrap();
    assert!(!carry(root.path(), "ses_2", "ses_1").unwrap());
    index(&root.path().join("ses_2"), &["second"]);

    rotated_start(root.path(), "ses_3", "ses_2");
    assert_eq!(texts_in(&root.path().join("ses_3")), named(&["second"]));
    assert!(awaited(root.path()).unwrap().is_empty());
}

#[test]
fn a_chain_of_carries_stops_at_a_session_it_already_passed() {
    let root = tempfile::tempdir().unwrap();
    resolve(root.path(), "ses_2", Some("ses_1")).unwrap();
    resolve(root.path(), "ses_1", Some("ses_2")).unwrap();
    let links = chain(root.path(), "ses_3", "ses_2").unwrap();
    let pairs: Vec<(&str, &str)> = links
        .iter()
        .map(|(later, earlier)| (later.as_str(), earlier.as_str()))
        .collect();
    assert_eq!(pairs, [("ses_2", "ses_1"), ("ses_3", "ses_2")]);
}
