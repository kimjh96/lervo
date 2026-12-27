use serde_json::{Value, json};

use super::{Held, identifier, image_data};

/// What an `image.read` is answered when the index holds `held` of its image.
fn answered(held: Held) -> Value {
    let request = identifier("req_1").unwrap();
    let session = identifier("ses_1").unwrap();
    serde_json::to_value(image_data(&request, &session, &"a".repeat(64), held)).unwrap()
}

/// The code is the one a window from before the reason knows: a window ends its connection on a code
/// it does not know, and a session host follows an install while such a window is still open.
#[test]
fn answers_an_unkept_image_apart_from_one_never_given() {
    assert_eq!(
        answered(Held::Kept("image/png", "iVBO".to_owned()))["data"],
        "iVBO"
    );
    let failed = |code: &str, parameters: Value| {
        json!({
            "kind": "request.failed",
            "requestId": "req_1",
            "code": code,
            "parameters": parameters,
        })
    };
    let unkept = failed("image_not_found", json!({ "reason": "StorageFull" }));
    assert_eq!(answered(Held::Unkept("StorageFull".to_owned())), unkept);
    let unknown = failed("image_not_found", json!({}));
    assert_eq!(answered(Held::Unknown), unknown);
}
