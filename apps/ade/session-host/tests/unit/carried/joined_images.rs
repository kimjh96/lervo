//! Which of two files under one image's name a join of indexes keeps.

use std::fs;
use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::SentImage;

use super::{carry, index};
use crate::images::{self, Held, Unnoted};

const IMAGE: &[u8] = b"the bytes of a pasted image";
const CUT: &[u8] = b"the bytes";
const CUT_SHORTER: &[u8] = b"the";

/// Keeps `IMAGE` in the index at `directory` and answers its file's name.
fn keep(directory: &Path) -> String {
    let image = SentImage {
        media_type: "image/png".to_owned(),
        data: STANDARD.encode(IMAGE),
    };
    assert!(images::keep(directory, &[image], &Unnoted::default()).is_empty());
    fs::read_dir(directory)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .find(|name| name.starts_with(images::PREFIX))
        .unwrap()
}

/// Joins an earlier index whose file of the image holds `earlier` with a session's index whose file
/// holds `own`, and answers what the joined index holds under the image's name.
fn joined(earlier: &[u8], own: &[u8]) -> Vec<u8> {
    let root = tempfile::tempdir().unwrap();
    let mut name = String::new();
    for (session, bytes) in [("ses_1", earlier), ("ses_2", own)] {
        let directory = root.path().join(session);
        index(&directory, &[session]);
        name = keep(&directory);
        fs::write(directory.join(&name), bytes).unwrap();
    }
    carry(root.path(), "ses_2", "ses_1").unwrap();
    assert!(!root.path().join("ses_1").exists());
    fs::read(root.path().join("ses_2").join(name)).unwrap()
}

#[test]
fn a_join_keeps_the_whole_image_of_the_session_over_a_cut_one_of_the_earlier_index() {
    assert_eq!(joined(CUT, IMAGE), IMAGE);
}

#[test]
fn a_join_keeps_the_whole_image_of_the_earlier_index_over_a_cut_one_of_the_session() {
    assert_eq!(joined(IMAGE, CUT), IMAGE);
}

#[test]
fn a_join_of_two_cut_images_still_carries_one() {
    assert_eq!(joined(CUT, CUT_SHORTER), CUT);
}

#[test]
fn a_join_carries_why_an_image_was_not_kept_and_shows_it_once_either_index_holds_it() {
    let id = "a".repeat(64);
    let note = format!("{}{id}.unkept", images::PREFIX);
    let file = format!("{}{id}.png", images::PREFIX);
    let joined = |own: Option<&[u8]>| {
        let root = tempfile::tempdir().unwrap();
        for session in ["ses_1", "ses_2"] {
            index(&root.path().join(session), &[session]);
        }
        fs::write(root.path().join("ses_1").join(&note), "StorageFull").unwrap();
        if let Some(bytes) = own {
            fs::write(root.path().join("ses_2").join(&file), bytes).unwrap();
        }
        carry(root.path(), "ses_2", "ses_1").unwrap();
        images::read(&root.path().join("ses_2"), &id, &Unnoted::default())
    };
    assert_eq!(joined(None), Held::Unkept("StorageFull".to_owned()));
    let kept = Held::Kept("image/png", STANDARD.encode(IMAGE));
    assert_eq!(joined(Some(IMAGE)), kept);
}
