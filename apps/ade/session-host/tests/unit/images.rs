use super::{STAGED, identity, keep, path, read, take};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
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
    assert_eq!(kept, Vec::<String>::new());
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &data).unwrap();
    let id = identity(&bytes);
    assert_eq!(read(directory.path(), &id), Some(("image/png", data)));
    assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    assert_eq!(read(directory.path(), &"0".repeat(64)), None);
    assert_eq!(read(directory.path(), "../../etc/passwd"), None);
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
    let whole = Some(("image/png", image.data));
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
    assert_eq!(unkept, ["IsADirectory"]);
    assert!(!path(directory.path(), &id, "png").exists());
    // What an end left under the staged name does not stop the next one.
    std::fs::remove_dir(&staged).unwrap();
    std::fs::write(&staged, b"cut").unwrap();
    assert!(keep(directory.path(), std::slice::from_ref(&image)).is_empty());
    assert_eq!(read(directory.path(), &id), Some(("image/png", image.data)));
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
    assert_eq!(unkept, ["unknown_format", "not_base64"]);
    assert!(read(directory.path(), &id).is_some());
}
