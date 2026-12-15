//! Relaunching the bundle through LaunchServices, and the plan a relaunched instance carries.

use std::ffi::OsString;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use super::installed::bundle_contents;
use crate::window::LaunchFocus;

/// The argument a relaunch passes when the new instance restarts the session host next.
const RESTART_HOST_ARGUMENT: &str = "--restart-host";

/// What a restart answers when it could not start the new instance.
pub(super) const RESTART_FAILED: &str = "app_restart_failed";

/// Whether this instance was launched to restart the session host, until the interface clears it
/// after handling. The shell reads `--restart-host` once at startup and the window reads only this
/// state, never the arguments, which stay in the process for its whole life; so once cleared, a
/// reloaded or remounted page restarts nothing again.
pub struct LaunchPlan {
    host_restart: AtomicBool,
}

impl LaunchPlan {
    /// The plan the process's `arguments` carry.
    pub fn from_arguments(arguments: impl IntoIterator<Item = OsString>) -> Self {
        Self {
            host_restart: AtomicBool::new(
                arguments
                    .into_iter()
                    .any(|argument| argument == RESTART_HOST_ARGUMENT),
            ),
        }
    }

    /// Whether this instance still has to restart the session host.
    pub(super) fn planned(&self) -> bool {
        self.host_restart.load(Ordering::SeqCst)
    }

    /// Ends the plan once the interface has handled it.
    pub(super) fn clear(&self) {
        self.host_restart.store(false, Ordering::SeqCst);
    }
}

/// How this instance relaunches its bundle: with the focus this launch chose, which the shell binds
/// once at startup, so the restart command never picks a focus of its own.
pub struct Relaunch {
    focus: LaunchFocus,
}

impl Relaunch {
    pub fn new(focus: LaunchFocus) -> Self {
        Self { focus }
    }

    /// Starts a new instance of the bundle whose program is `executable` by calling `open` with the
    /// arguments of `/usr/bin/open`. `open` answers whether the new instance started.
    pub(super) fn start(
        &self,
        executable: &Path,
        restart_host: bool,
        open: impl FnOnce(&[OsString]) -> bool,
    ) -> Result<(), String> {
        let bundle = bundle_contents(executable)
            .and_then(|contents| contents.parent().map(Path::to_path_buf))
            .ok_or(RESTART_FAILED)?;
        if open(&open_arguments(&bundle, restart_host, self.focus)) {
            Ok(())
        } else {
            Err(RESTART_FAILED.to_owned())
        }
    }
}

/// The arguments of `open` that start a new instance of `bundle`, which restarts the session host
/// when `restart_host` is set. LaunchServices brings the instance it starts to the front unless
/// told `-g`, so an instance that leaves focus starts one that leaves it too.
fn open_arguments(bundle: &Path, restart_host: bool, focus: LaunchFocus) -> Vec<OsString> {
    let mut arguments = vec![OsString::from("-n")];
    if !focus.takes() {
        arguments.push(OsString::from("-g"));
    }
    arguments.push(bundle.as_os_str().to_owned());
    if restart_host {
        arguments.extend([
            OsString::from("--args"),
            OsString::from(RESTART_HOST_ARGUMENT),
        ]);
    }
    arguments
}

#[cfg(all(test, unix))]
mod tests {
    use std::path::Path;

    use super::{LaunchFocus, LaunchPlan, RESTART_FAILED, Relaunch, open_arguments};

    /// The arguments `relaunch` hands to `open` for the bundle's program, and its answer.
    fn relaunched(relaunch: &Relaunch, started: bool) -> (Vec<String>, Result<(), String>) {
        let mut seen = Vec::new();
        let answer = relaunch.start(
            Path::new("/Applications/Lervo.app/Contents/MacOS/Lervo"),
            true,
            |arguments| {
                seen = arguments
                    .iter()
                    .map(|argument| argument.to_string_lossy().into_owned())
                    .collect();
                started
            },
        );
        (seen, answer)
    }

    #[test]
    fn a_relaunch_that_restarts_the_session_host_passes_its_argument() {
        let bundle = Path::new("/Applications/Lervo.app");
        assert_eq!(
            open_arguments(bundle, false, LaunchFocus::Take),
            ["-n", "/Applications/Lervo.app"]
        );
        assert_eq!(
            open_arguments(bundle, true, LaunchFocus::Take),
            ["-n", "/Applications/Lervo.app", "--args", "--restart-host"]
        );
    }

    #[test]
    fn a_launch_that_leaves_focus_relaunches_in_the_background() {
        let bundle = Path::new("/Applications/Lervo.app");
        assert_eq!(
            open_arguments(bundle, false, LaunchFocus::Leave),
            ["-n", "-g", "/Applications/Lervo.app"]
        );
        assert_eq!(
            open_arguments(bundle, true, LaunchFocus::Leave),
            [
                "-n",
                "-g",
                "/Applications/Lervo.app",
                "--args",
                "--restart-host"
            ]
        );
    }

    #[test]
    fn a_restart_relaunches_with_the_focus_its_launch_chose() {
        let (measured, answer) = relaunched(&Relaunch::new(LaunchFocus::for_launch(true)), true);
        assert_eq!(
            measured,
            [
                "-n",
                "-g",
                "/Applications/Lervo.app",
                "--args",
                "--restart-host"
            ]
        );
        assert_eq!(answer, Ok(()));
        let (person, _) = relaunched(&Relaunch::new(LaunchFocus::for_launch(false)), true);
        assert_eq!(
            person,
            ["-n", "/Applications/Lervo.app", "--args", "--restart-host"]
        );
    }

    #[test]
    fn a_restart_that_starts_nothing_answers_its_failure() {
        let relaunch = Relaunch::new(LaunchFocus::Take);
        assert_eq!(
            relaunched(&relaunch, false).1,
            Err(RESTART_FAILED.to_owned())
        );
        assert_eq!(
            relaunch.start(Path::new("/repo/target/debug/Lervo"), false, |_| {
                panic!("a program outside a bundle opens nothing")
            }),
            Err(RESTART_FAILED.to_owned())
        );
    }

    #[test]
    fn only_the_restart_host_argument_plans_a_session_host_restart() {
        let planned = |arguments: &[&str]| {
            LaunchPlan::from_arguments(arguments.iter().map(std::ffi::OsString::from)).planned()
        };
        assert!(planned(&[
            "/Applications/Lervo.app/Contents/MacOS/Lervo",
            "--restart-host"
        ]));
        assert!(!planned(&["/Applications/Lervo.app/Contents/MacOS/Lervo"]));
        assert!(!planned(&["Lervo", "--restart-hosts", "-psn_0_1"]));
    }
}
