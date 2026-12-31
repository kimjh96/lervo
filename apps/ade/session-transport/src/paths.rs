//! Where the session host keeps its state on each platform.

use std::path::{Path, PathBuf};

/// Names a state directory that replaces the platform default, so an isolated session host can
/// serve beside the user's own: tests, the interface harness, and a second profile.
pub const DIRECTORY_VARIABLE: &str = "LERVO_SESSION_HOST_DIR";

const CLAIMS: &str = "session-claims";

/// The session host's files inside one owner-only state directory.
#[derive(Clone, Debug)]
pub struct Layout {
    pub root: PathBuf,
    pub socket: PathBuf,
    pub token: PathBuf,
    pub lock: PathBuf,
    /// One conversation index per native session.
    pub indexes: PathBuf,
    /// The diagnostics log, with one rotated file beside it.
    pub diagnostics: PathBuf,
    /// The resident core's standard error, with one rotated file beside it.
    pub core_errors: PathBuf,
    /// The moves of the conversation's view no reader made, with one rotated file beside it. The
    /// shell writes it, not the session host.
    pub view_moves: PathBuf,
    /// Held while a shell writes `view_moves`, since several apps can share one state directory.
    pub view_moves_lock: PathBuf,
    /// What each scroll showed and what the page did meanwhile, with one rotated file beside it.
    /// The shell writes it, and holds the lock while it does, for the same reasons.
    pub scrolls: PathBuf,
    pub scrolls_lock: PathBuf,
    /// The lines that came late into a conversation, with one rotated file beside it. The shell
    /// writes it, and holds the lock while it does, for the same reasons.
    pub late_lines: PathBuf,
    pub late_lines_lock: PathBuf,
    /// The turns the core may not have heard about, and the sessions the owner stopped.
    pub turns: PathBuf,
    /// Where the session host claims each provider session it runs, so a second session host
    /// refuses it. Inside `root` for an isolated layout; the executable uses `shared_claims`, so
    /// every session host of the OS user sees the same claims whatever its state directory.
    pub claims: PathBuf,
    /// Present while the running session host was started without the login shell's `PATH`, so
    /// the next shell that reaches it replaces it with one that has it. Only the session host that
    /// holds the lock writes or removes it, before its socket answers, so it always describes the
    /// session host that answers. A successor it hands over to gets the same arguments and
    /// environment, so the mark stays true across a handover.
    pub without_login_path: PathBuf,
    /// What a session host leaves for the installed one that takes over inside its process. It is
    /// there only for that moment.
    pub taking_over: PathBuf,
}

impl Layout {
    /// The layout inside `root`.
    pub fn at(root: impl AsRef<Path>) -> Self {
        let root = root.as_ref().to_path_buf();
        Self {
            socket: root.join("session-host.sock"),
            token: root.join("connection-token"),
            lock: root.join("session-host.lock"),
            indexes: root.join("conversations"),
            diagnostics: root.join("diagnostics.log"),
            core_errors: root.join("core-stderr.log"),
            view_moves: root.join("view-moves.log"),
            view_moves_lock: root.join("view-moves.lock"),
            scrolls: root.join("scrolls.log"),
            scrolls_lock: root.join("scrolls.lock"),
            late_lines: root.join("late-lines.log"),
            late_lines_lock: root.join("late-lines.lock"),
            turns: root.join("turns.json"),
            claims: root.join(CLAIMS),
            without_login_path: root.join("session-host.no-login-path"),
            taking_over: root.join("session-host.handover.json"),
            root,
        }
    }

    /// The directory `LERVO_SESSION_HOST_DIR` names when it is set and not empty, otherwise the
    /// platform default. The shell and the session host both resolve it this way, so a shell
    /// started with the variable reaches, and when needed starts, the session host it names.
    pub fn for_user() -> Option<Self> {
        match std::env::var_os(DIRECTORY_VARIABLE) {
            Some(directory) if !directory.is_empty() => Some(Self::at(directory)),
            _ => Self::default_for_user(),
        }
    }

    /// The platform default: `~/Library/Application Support/dev.lervo.ade` on macOS and
    /// `$XDG_STATE_HOME/lervo-ade` (or `~/.local/state/lervo-ade`) on Linux and WSL.
    pub fn default_for_user() -> Option<Self> {
        let root = if cfg!(target_os = "macos") {
            dirs::data_local_dir()?.join("dev.lervo.ade")
        } else {
            dirs::state_dir()
                .or_else(|| dirs::home_dir().map(|home| home.join(".local/state")))?
                .join("lervo-ade")
        };
        Some(Self::at(root))
    }

    /// The claims directory every session host of the OS user shares: the one inside the platform
    /// default, even for a session host that serves from another state directory.
    pub fn shared_claims() -> Option<PathBuf> {
        Self::default_for_user().map(|layout| layout.claims)
    }
}
