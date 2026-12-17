//! What a read that finds a damaged segment of a native index does (ADR-0824). An open after the
//! index's transcript mark reads only the segments after the mark, so it cannot see damage before
//! it; reading those segments every open would cost the conversation's whole history again. A
//! range read finds such damage where it lies instead, and drops the mark, so the next open reads
//! the transcript whole and rebuilds the index, as it does any damaged index.

use std::path::Path;

use crate::diagnostics::{Diagnostics, Field};
use crate::rebuild::INDEX_DAMAGED;
use crate::transcript_mark;

/// Drops the transcript mark of `session`'s index in `directory`, a read of which found a damaged
/// segment, and records `session.transcript_mark_dropped` when it had one. A mark that cannot be
/// removed is recorded as `session.transcript_mark_unremoved`; the next read that finds the
/// damage tries again.
pub(crate) fn found(directory: &Path, session: &str, diagnostics: &Diagnostics) {
    let event = match transcript_mark::remove(directory) {
        Ok(false) => return,
        Ok(true) => "session.transcript_mark_dropped",
        Err(_) => "session.transcript_mark_unremoved",
    };
    let fields = [
        ("session", Field::Code(session)),
        ("reason", Field::Code(INDEX_DAMAGED)),
    ];
    diagnostics.record(event, &fields);
}

#[cfg(test)]
mod tests {
    use super::found;
    use crate::diagnostics::Diagnostics;
    use crate::transcript_mark::{self, Resume};

    #[test]
    fn drops_the_mark_of_an_index_a_read_found_damaged() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("ses_1");
        std::fs::create_dir(&path).unwrap();
        let resume = Resume {
            after: "m1".to_owned(),
            kept: 3,
        };
        transcript_mark::write(&path, &resume).unwrap();

        found(&path, "ses_1", &Diagnostics::disabled());
        assert_eq!(transcript_mark::read(&path).unwrap(), None);
        // An index with no mark stays as it is.
        found(&path, "ses_1", &Diagnostics::disabled());
        assert_eq!(transcript_mark::read(&path).unwrap(), None);
    }
}
