use lervo_session_store::ConversationStore;

use super::{of_a_room, of_a_turn, seed};
use crate::seed::CACHE_BYTES;

#[test]
fn each_line_is_an_item_the_contract_accepts_and_is_seeded_once() {
    for notices in [of_a_room, of_a_turn] {
        let directory = tempfile::tempdir().expect("a directory");
        // A second start of the same state directory finds the lines already there.
        for _ in 0..2 {
            seed(directory.path(), notices()).expect("the lines are seeded");
        }
        let store =
            ConversationStore::open(directory.path(), CACHE_BYTES).expect("the index opens");
        assert_eq!(Ok(store.len()), u64::try_from(notices().len()));
    }
}
