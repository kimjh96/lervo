//! Claims on provider sessions, shared by every session host of the OS user (session-host
//! protocol, "Host state directory"). A session host claims a provider session before it runs the
//! provider's process and keeps the claim until that process ends, so a second session host that
//! serves from another state directory refuses the session instead of resuming it beside the
//! first. A claim is an exclusive lock on a file named by the digest of the session's identifier;
//! the OS releases it when the session host exits, however it exits. A program that takes over in
//! place keeps the claims of the one before it (`in_place`).

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use lervo_session_stream::LentFile;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// How often a claim retries a file another session host removed between its open and its lock.
const REMOVED_RETRIES: usize = 3;
/// What a claim file's name ends with, after the digest of its session's identifier.
const CLAIM_EXTENSION: &str = "lock";

/// Why a session could not be claimed.
#[derive(Debug, thiserror::Error)]
pub(crate) enum ClaimError {
    /// Another session host runs the session's provider.
    #[error("session_held_elsewhere")]
    Held,
    #[error("session_claim_io: {0}")]
    Io(#[from] io::Error),
}

/// One claim this session host holds. Its generation tells a release for an earlier process of
/// the session from one for the process that runs now.
struct Held {
    generation: u64,
    path: PathBuf,
    /// Holds the lock until it drops.
    file: File,
}

/// One claim as the next program of this session host takes it over, its lock never let go.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LentClaim {
    session: String,
    generation: u64,
    file: LentFile,
}

/// The claims this session host holds, by session, in one shared directory.
pub(crate) struct Claims {
    directory: PathBuf,
    held: Mutex<HashMap<String, Held>>,
}

impl Claims {
    /// The claims in `directory`, which every session host of the OS user shares.
    pub(crate) fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            held: Mutex::new(HashMap::new()),
        }
    }

    /// Claims `session` for the process that `generation` starts. A session this host already
    /// claims, such as one switching its conversation mode, keeps its claim under the new
    /// generation. Blocking: call it off the async workers.
    pub(crate) fn claim(&self, session: &str, generation: u64) -> Result<(), ClaimError> {
        let mut held = self.held();
        if let Some(claim) = held.get_mut(session) {
            claim.generation = generation;
            return Ok(());
        }
        let path = self.directory.join(file_name(session));
        let file = lock(&path)?;
        held.insert(
            session.to_owned(),
            Held {
                generation,
                path,
                file,
            },
        );
        Ok(())
    }

    /// Whether this session host claims `session`.
    pub(crate) fn holds(&self, session: &str) -> bool {
        self.held().contains_key(session)
    }

    /// Releases the claim of `session` when it still belongs to `generation`: the process that
    /// generation started ended, and no later one took the claim over. Removing the file before
    /// unlocking it keeps the directory as large as the claims held.
    pub(crate) fn release(&self, session: &str, generation: u64) {
        let mut held = self.held();
        if held
            .get(session)
            .is_some_and(|claim| claim.generation == generation)
            && let Some(claim) = held.remove(session)
        {
            let _ = fs::remove_file(&claim.path);
        }
    }

    /// The sessions other session hosts claim, by the digest their claim files are named by. It
    /// looks without a lock, since even a short one would refuse a claim made meanwhile, so the
    /// file of a host that was killed counts until a claim or a `sweep` takes it. Blocking.
    pub(crate) fn elsewhere(&self) -> io::Result<Vec<String>> {
        let held = self.held();
        let own: HashSet<&Path> = held.values().map(|claim| claim.path.as_path()).collect();
        let mut digests = Vec::new();
        for entry in fs::read_dir(&self.directory)? {
            let path = entry?.path();
            if !own.contains(path.as_path())
                && path
                    .extension()
                    .is_some_and(|extension| extension == CLAIM_EXTENSION)
                && let Some(digest) = path.file_stem().and_then(|stem| stem.to_str())
            {
                digests.push(digest.to_owned());
            }
        }
        Ok(digests)
    }

    /// Lets the next program inherit every claim. `take_back` undoes it.
    pub(crate) fn lend(&self) -> io::Result<Vec<LentClaim>> {
        let held = self.held();
        let lent = held.iter().map(|(session, claim)| {
            Ok(LentClaim {
                session: session.clone(),
                generation: claim.generation,
                file: LentFile::lend(&claim.file)?,
            })
        });
        lent.collect()
    }

    /// No program started from now on inherits a claim. Reports how many could not be taken back.
    pub(crate) fn take_back(&self) -> usize {
        let held = self.held();
        let kept = held.values().map(|claim| LentFile::take_back(&claim.file));
        kept.filter(Result::is_err).count()
    }

    /// Holds the claims the last program lent. Returns the sessions whose claim was lost, which run
    /// on without one, as after a claim the system could not record. Before `sweep`, and blocking.
    pub(crate) fn adopt(&self, lent: Vec<LentClaim>) -> Vec<String> {
        let mut held = self.held();
        let mut lost = Vec::new();
        for claim in lent {
            // Linux lets go of the lock as the file is taken over; macOS keeps it.
            let locked = claim.file.take().and_then(|file| {
                file.try_lock()?;
                Ok(file)
            });
            let Ok(file) = locked else {
                lost.push(claim.session);
                continue;
            };
            let path = self.directory.join(file_name(&claim.session));
            let generation = claim.generation;
            held.insert(
                claim.session,
                Held {
                    generation,
                    path,
                    file,
                },
            );
        }
        lost
    }

    /// Removes the files of claims no session host holds, such as those a session host left when
    /// it exited while its providers ran. Blocking: call it off the async workers.
    pub(crate) fn sweep(&self) {
        let Ok(entries) = fs::read_dir(&self.directory) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(file) = OpenOptions::new().write(true).open(&path) else {
                continue;
            };
            if file.try_lock().is_ok() && same_file(&path, &file) {
                let _ = fs::remove_file(&path);
            }
        }
    }

    fn held(&self) -> MutexGuard<'_, HashMap<String, Held>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Locks the claim file at `path`, creating it. Another session host may remove the file between
/// this open and this lock, as it releases its own claim; the lock then holds a file no one else
/// can find, so the claim opens the path again.
fn lock(path: &Path) -> Result<File, ClaimError> {
    for _ in 0..REMOVED_RETRIES {
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(path)?;
        match file.try_lock() {
            Ok(()) if same_file(path, &file) => return Ok(file),
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Err(ClaimError::Held),
            Err(TryLockError::Error(error)) => return Err(ClaimError::Io(error)),
        }
    }
    Err(ClaimError::Held)
}

/// Whether `path` still names the file `file` opened.
#[cfg(unix)]
fn same_file(path: &Path, file: &File) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (fs::metadata(path), file.metadata()) {
        (Ok(named), Ok(opened)) => named.dev() == opened.dev() && named.ino() == opened.ino(),
        _ => false,
    }
}

/// Windows refuses to remove a file another process holds open, so the path names it still.
#[cfg(not(unix))]
fn same_file(path: &Path, _file: &File) -> bool {
    path.exists()
}

/// The claim file of `session`: the digest of its identifier, so no identifier shapes a path.
fn file_name(session: &str) -> String {
    let digest = Sha256::digest(session.as_bytes());
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{hex}.{CLAIM_EXTENSION}")
}

#[cfg(test)]
mod tests {
    use super::{ClaimError, Claims};

    fn claims(directory: &tempfile::TempDir) -> Claims {
        Claims::new(directory.path().to_path_buf())
    }

    #[test]
    fn refuses_a_session_another_host_claims() {
        let directory = tempfile::tempdir().unwrap_or_else(|error| panic!("{error}"));
        let (first, second) = (claims(&directory), claims(&directory));
        assert!(first.claim("ses_1", 1).is_ok());
        assert!(matches!(second.claim("ses_1", 1), Err(ClaimError::Held)));
        assert!(second.claim("ses_2", 1).is_ok());
    }

    #[test]
    fn names_the_sessions_only_other_hosts_claim() {
        let directory = tempfile::tempdir().unwrap_or_else(|error| panic!("{error}"));
        let (first, second) = (claims(&directory), claims(&directory));
        assert!(first.claim("ses_1", 1).is_ok());
        assert!(second.claim("ses_2", 1).is_ok());
        // SHA-256 of "ses_1", which the core computes from the session it knows.
        let digest = "46bf2fa87b4820eabd28fa94f4fa05e629c2c41e5a37f59ce44f6882c3447c36";
        assert_eq!(second.elsewhere().ok(), Some(vec![digest.to_owned()]));
        // Looking takes nothing from the host that claims it.
        assert!(matches!(second.claim("ses_1", 1), Err(ClaimError::Held)));
        first.release("ses_1", 1);
        assert_eq!(second.elsewhere().ok(), Some(Vec::new()));
    }

    #[test]
    fn frees_the_session_when_its_process_ends() {
        let directory = tempfile::tempdir().unwrap_or_else(|error| panic!("{error}"));
        let (first, second) = (claims(&directory), claims(&directory));
        assert!(first.claim("ses_1", 1).is_ok());
        first.release("ses_1", 1);
        assert!(second.claim("ses_1", 1).is_ok());
        second.release("ses_1", 1);
        assert_eq!(files(&directory), 0);
    }

    #[test]
    fn keeps_the_claim_for_a_later_process_of_the_same_session() {
        let directory = tempfile::tempdir().unwrap_or_else(|error| panic!("{error}"));
        let (first, second) = (claims(&directory), claims(&directory));
        assert!(first.claim("ses_1", 1).is_ok());
        // A mode switch starts the session's next process before the first one's release runs.
        assert!(first.claim("ses_1", 2).is_ok());
        first.release("ses_1", 1);
        assert!(matches!(second.claim("ses_1", 1), Err(ClaimError::Held)));
        first.release("ses_1", 2);
        assert!(second.claim("ses_1", 1).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn hands_its_claims_to_the_next_program() {
        let directory = tempfile::tempdir().unwrap_or_else(|error| panic!("{error}"));
        let (last, next, other) = (claims(&directory), claims(&directory), claims(&directory));
        assert!(last.claim("ses_1", 7).is_ok());
        let lent = last.lend().unwrap_or_else(|error| panic!("{error}"));
        // The program that lent them is gone once the next one runs.
        std::mem::forget(last);
        assert_eq!(next.adopt(lent), Vec::<String>::new());
        next.sweep();
        assert!(matches!(other.claim("ses_1", 1), Err(ClaimError::Held)));
        next.release("ses_1", 7);
        assert_eq!(files(&directory), 0);
    }

    #[test]
    fn sweeps_only_the_claims_no_host_holds() {
        let directory = tempfile::tempdir().unwrap_or_else(|error| panic!("{error}"));
        let (first, second) = (claims(&directory), claims(&directory));
        assert!(first.claim("ses_held", 1).is_ok());
        {
            let exited = claims(&directory);
            assert!(exited.claim("ses_left", 1).is_ok());
            // A session host that exits keeps its files but loses its locks.
        }
        assert_eq!(files(&directory), 2);
        second.sweep();
        assert_eq!(files(&directory), 1);
        assert!(matches!(second.claim("ses_held", 1), Err(ClaimError::Held)));
    }

    fn files(directory: &tempfile::TempDir) -> usize {
        std::fs::read_dir(directory.path())
            .map(Iterator::count)
            .unwrap_or_default()
    }
}
