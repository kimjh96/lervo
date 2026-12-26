use super::{Held, NOTE, STAGED, Unkept, Unnoted, identity, path, take};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use std::path::Path;

use lervo_session_core::ports::SentImage;
use serde_json::json;

/// An image as a message carries it, and its identity.
fn sent() -> (SentImage, String) {
    let bytes = [7; 1_000];
    let image = SentImage {
        media_type: "image/png".to_owned(),
        data: STANDARD.encode(bytes),
    };
    (image, identity(&bytes))
}

/// `keep` for a session host that remembers no image yet.
fn keep(directory: &Path, images: &[SentImage]) -> Vec<Unkept> {
    super::keep(directory, images, &Unnoted::default())
}

/// `read` for a session host that remembers no image.
fn read(directory: &Path, id: &str) -> Held {
    super::read(directory, id, &Unnoted::default())
}

/// What `keep` answers for an image whose note says why it is not kept.
fn noted(reason: &str) -> Unkept {
    Unkept {
        reason: reason.to_owned(),
        noted: true,
    }
}

#[test]
fn takes_the_instructions_images_out_of_the_start_arguments() {
    let mut arguments = json!({
        "instruction": "Fix the sign-in hint",
        "images": [
            {"mediaType": "image/png", "data": "iVBO"},
            {"mediaType": "image/tiff", "data": "AAAA"},
            {"mediaType": "image/png", "data": ""},
        ],
    })
    .as_object()
    .unwrap()
    .clone();
    let images = take(&mut arguments);
    assert_eq!(images.len(), 1);
    assert_eq!(images[0].media_type, "image/png");
    assert!(!arguments.contains_key("images"));
    assert_eq!(arguments["instruction"], "Fix the sign-in hint");
}

#[test]
fn keeps_an_image_under_its_identity_and_reads_it_back() {
    let directory = tempfile::tempdir().unwrap();
    let data = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAAfFcSJ".to_owned();
    let image = SentImage {
        media_type: "image/png".to_owned(),
        data: data.clone(),
    };
    let kept = keep(directory.path(), &[image.clone(), image]);
    assert_eq!(kept, []);
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &data).unwrap();
    let id = identity(&bytes);
    assert_eq!(read(directory.path(), &id), Held::Kept("image/png", data));
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    assert_eq!(read(directory.path(), &"0".repeat(64)), Held::Unknown);
    assert_eq!(read(directory.path(), "../../etc/passwd"), Held::Unknown);
}

#[test]
fn repairs_an_image_cut_short_when_it_is_sent_again() {
    let directory = tempfile::tempdir().unwrap();
    let (image, id) = sent();
    let target = path(directory.path(), &id, "png");
    std::fs::write(&target, b"cut").unwrap();
    // A join of indexes links images, so the cut one may belong to another index too.
    let linked = directory.path().join("linked");
    std::fs::hard_link(&target, &linked).unwrap();
    assert!(keep(directory.path(), std::slice::from_ref(&image)).is_empty());
    let whole = Held::Kept("image/png", image.data);
    assert_eq!(read(directory.path(), &id), whole);
    // Replaced, not written over: an end meanwhile would have left the name with part of it.
    assert_eq!(std::fs::read(linked).unwrap(), b"cut");
}

#[test]
fn gives_an_image_its_name_only_once_it_is_whole() {
    let directory = tempfile::tempdir().unwrap();
    let (image, id) = sent();
    let staged = directory.path().join(STAGED);
    std::fs::create_dir(&staged).unwrap();
    let unkept = keep(directory.path(), std::slice::from_ref(&image));
    assert_eq!(unkept, [noted("IsADirectory")]);
    assert!(!path(directory.path(), &id, "png").exists());
    // What an end left under the staged name does not stop the next one.
    std::fs::remove_dir(&staged).unwrap();
    std::fs::write(&staged, b"cut").unwrap();
    assert!(keep(directory.path(), std::slice::from_ref(&image)).is_empty());
    let whole = Held::Kept("image/png", image.data);
    assert_eq!(read(directory.path(), &id), whole);
    assert!(!staged.exists());
}

#[test]
fn tells_why_each_image_is_not_kept_and_keeps_the_rest() {
    let directory = tempfile::tempdir().unwrap();
    let (whole, id) = sent();
    let of = |media_type: &str, data: &str| SentImage {
        media_type: media_type.to_owned(),
        data: data.to_owned(),
    };
    let images = [of("image/tiff", "AAAA"), of("image/png", "no!"), whole];
    let unkept = keep(directory.path(), &images);
    let not_base64 = Unkept {
        reason: "not_base64".to_owned(),
        noted: false,
    };
    assert_eq!(unkept, [noted("unknown_format"), not_base64]);
    assert!(matches!(read(directory.path(), &id), Held::Kept(..)));
}

#[test]
fn tells_an_image_it_could_not_keep_from_one_it_was_never_given() {
    let directory = tempfile::tempdir().unwrap();
    let (image, id) = sent();
    assert_eq!(read(directory.path(), &id), Held::Unknown);
    let staged = directory.path().join(STAGED);
    std::fs::create_dir(&staged).unwrap();
    let _ = keep(directory.path(), std::slice::from_ref(&image));
    let unkept = Held::Unkept("IsADirectory".to_owned());
    assert_eq!(read(directory.path(), &id), unkept);
    // Sent again and kept, the image shows and nothing says it was not kept.
    std::fs::remove_dir(&staged).unwrap();
    assert!(keep(directory.path(), std::slice::from_ref(&image)).is_empty());
    let whole = Held::Kept("image/png", image.data);
    assert_eq!(read(directory.path(), &id), whole);
    assert!(!path(directory.path(), &id, NOTE).exists());
}

#[test]
fn remembers_an_unkept_image_that_left_no_note_until_there_is_room_for_it() {
    let directory = tempfile::tempdir().unwrap();
    let (image, id) = sent();
    let unnoted = Unnoted::default();
    // The directory is gone, so neither the image nor its note can be written.
    let gone = directory.path().join("gone");
    let unkept = super::keep(&gone, std::slice::from_ref(&image), &unnoted);
    let left_none = Unkept {
        reason: "NotFound".to_owned(),
        noted: false,
    };
    assert_eq!(unkept, [left_none]);
    let told = Held::Unkept("NotFound".to_owned());
    assert_eq!(super::read(&gone, &id, &unnoted), told);
    // Another session's image of the same identity is not this one.
    assert_eq!(super::read(directory.path(), &id, &unnoted), Held::Unknown);
    // Once the note can be written, a read writes it, and it outlasts this session host.
    std::fs::create_dir(&gone).unwrap();
    assert_eq!(super::read(&gone, &id, &unnoted), told);
    assert_eq!(read(&gone, &id), told);
    assert!(unnoted.entries().is_empty());
}

#[test]
fn forgets_an_unnoted_image_once_it_is_kept_and_remembers_a_bounded_number() {
    let directory = tempfile::tempdir().unwrap();
    let (image, id) = sent();
    let unnoted = Unnoted::default();
    let gone = directory.path().join("gone");
    let _ = super::keep(&gone, std::slice::from_ref(&image), &unnoted);
    std::fs::create_dir(&gone).unwrap();
    assert!(super::keep(&gone, std::slice::from_ref(&image), &unnoted).is_empty());
    let whole = Held::Kept("image/png", image.data);
    assert_eq!(super::read(&gone, &id, &unnoted), whole);
    assert!(unnoted.entries().is_empty());
    for number in 0..=super::MAX_UNNOTED {
        unnoted.remember(number.to_string().into(), "StorageFull".to_owned());
    }
    assert_eq!(unnoted.entries().len(), super::MAX_UNNOTED);
    assert_eq!(unnoted.entries()[0].0, Path::new("1"));
}

#[test]
fn still_tells_an_unkept_image_whose_note_was_cut_short() {
    let directory = tempfile::tempdir().unwrap();
    let (_, id) = sent();
    for cut in ["", "not a code"] {
        std::fs::write(path(directory.path(), &id, NOTE), cut).unwrap();
        let unkept = Held::Unkept("unknown".to_owned());
        assert_eq!(read(directory.path(), &id), unkept);
    }
}

#[test]
fn gives_back_the_room_of_an_image_that_could_not_get_its_name() {
    let directory = tempfile::tempdir().unwrap();
    let (image, id) = sent();
    // Written whole under the staged name, but a directory stands where it would go.
    std::fs::create_dir(path(directory.path(), &id, "png")).unwrap();
    let unkept = keep(directory.path(), std::slice::from_ref(&image));
    assert_eq!(unkept, [noted("IsADirectory")]);
    assert!(!directory.path().join(STAGED).exists());
}

#[test]
fn finds_an_image_kept_while_its_note_was_looked_for() {
    let directory = tempfile::tempdir().unwrap();
    let (image, id) = sent();
    let note = path(directory.path(), &id, NOTE);
    // A pipe for a note holds the read there, past its first look for the image.
    let made = std::process::Command::new("mkfifo").arg(&note).status();
    assert!(made.unwrap().success());
    let whole = Held::Kept("image/png", image.data.clone());
    std::thread::scope(|scope| {
        let reading = scope.spawn(|| read(directory.path(), &id));
        let mut held = std::fs::OpenOptions::new().write(true).open(&note).unwrap();
        assert!(keep(directory.path(), std::slice::from_ref(&image)).is_empty());
        assert!(!note.exists());
        // What is no text is no note, as when the note is gone.
        std::io::Write::write_all(&mut held, &[0xff]).unwrap();
        drop(held);
        assert_eq!(reading.join().unwrap(), whole);
    });
}
