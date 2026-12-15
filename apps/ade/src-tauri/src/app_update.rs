//! Restarting into a newer installed application (ADE session-host protocol, "Restarting into a
//! newer application"). Installing a newer bundle replaces the files under a running window, which
//! keeps running the old code. The shell reads the version the bundle on disk names, so the
//! interface can offer a restart, and relaunches the bundle through LaunchServices. The session
//! host outlives the window, so a restart ends no session. A restart that also brings a newer
//! session host passes `--restart-host` to the new instance, which then restarts the session host
//! once ("One restart for both").

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Runtime, State};

use crate::window::LaunchFocus;

/// The argument a relaunch passes when the new instance restarts the session host next.
const RESTART_HOST_ARGUMENT: &str = "--restart-host";

/// What a restart answers when it could not start the new instance.
const RESTART_FAILED: &str = "app_restart_failed";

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
}

/// How long every file the restart starts must have stood unchanged before the shell names the
/// installed version. An install that copies the bundle file by file is still writing it before
/// then, and an offer then could start a new `Info.plist` beside an old or partial program.
const SETTLED: Duration = Duration::from_secs(60);

/// The running application's version and the one its bundle on disk names.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppVersions {
    pub running: String,
    /// `None` outside a bundle, such as a development build, while the bundle's files changed
    /// within `SETTLED`, and when the bundle names no version or no program it can start.
    pub installed: Option<String>,
}

/// The running version and the installed bundle's. The interface compares them.
#[tauri::command]
pub fn app_versions<R: Runtime>(app: AppHandle<R>) -> AppVersions {
    AppVersions {
        running: app.package_info().version.to_string(),
        installed: std::env::current_exe()
            .ok()
            .and_then(|executable| bundle_contents(&executable))
            .and_then(|contents| installed_version(&contents, SystemTime::now())),
    }
}

/// Whether this instance was launched to restart the session host. Reading leaves the plan, so a
/// remounted interface still finds it; `app_clear_planned_host_restart` ends it.
#[tauri::command]
pub fn app_planned_host_restart(plan: State<'_, LaunchPlan>) -> bool {
    plan.host_restart.load(Ordering::SeqCst)
}

/// Ends the plan once the interface has handled it, so a reloaded page restarts nothing.
#[tauri::command]
pub fn app_clear_planned_host_restart(plan: State<'_, LaunchPlan>) {
    plan.host_restart.store(false, Ordering::SeqCst);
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
    fn start(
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

/// Starts a new instance of the bundle on disk through LaunchServices, then exits, so no answer
/// reaches the interface. With `restart_host`, the new instance restarts the session host once it
/// offers that restart. A launch that leaves focus, a measured one, relaunches the same way. When
/// the new instance cannot be started, this one keeps running and answers `app_restart_failed`.
#[tauri::command]
pub fn app_restart<R: Runtime>(
    app: AppHandle<R>,
    relaunch: State<'_, Relaunch>,
    restart_host: Option<bool>,
) -> Result<(), String> {
    let executable = std::env::current_exe().map_err(|_| RESTART_FAILED)?;
    relaunch.start(&executable, restart_host.unwrap_or(false), |arguments| {
        // `open` returns once LaunchServices has started the new instance, which owns its own
        // session and process group.
        Command::new("/usr/bin/open")
            .args(arguments)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    })?;
    app.cleanup_before_exit();
    std::process::exit(0);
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

/// `Contents/` of the bundle whose `Contents/MacOS/` holds `executable`.
fn bundle_contents(executable: &Path) -> Option<PathBuf> {
    let programs = executable.parent()?;
    let contents = programs.parent()?;
    (programs.file_name()? == "MacOS" && contents.file_name()? == "Contents")
        .then(|| contents.to_path_buf())
}

/// The version `contents/Info.plist` names, once the list, the program it names, and every other
/// file in `contents/MacOS/`, such as the session host, have settled at `now`. The program must be
/// executable.
fn installed_version(contents: &Path, now: SystemTime) -> Option<String> {
    let list = contents.join("Info.plist");
    let information: plist::Dictionary = plist::from_file(&list).ok()?;
    let version = information
        .get("CFBundleShortVersionString")?
        .as_string()?
        .trim();
    let program = contents
        .join("MacOS")
        .join(information.get("CFBundleExecutable")?.as_string()?);
    if version.is_empty() || !executable(&program) || !settled(&list, now) {
        return None;
    }
    let programs = std::fs::read_dir(contents.join("MacOS")).ok()?;
    for entry in programs {
        if !settled(&entry.ok()?.path(), now) {
            return None;
        }
    }
    Some(version.to_owned())
}

/// Whether `path` is a file someone may execute.
fn executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path)
            .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// Whether `path` last changed at least `SETTLED` before `now`. It reads the status change time,
/// which a copy that keeps modification times still sets, so a bundle copied with `ditto` counts
/// from its copy.
fn settled(path: &Path, now: SystemTime) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let Ok(metadata) = std::fs::symlink_metadata(path) else {
            return false;
        };
        let Ok(seconds) = u64::try_from(metadata.ctime()) else {
            return false;
        };
        let changed = SystemTime::UNIX_EPOCH + Duration::from_secs(seconds);
        now.duration_since(changed)
            .is_ok_and(|elapsed| elapsed >= SETTLED)
    }
    #[cfg(not(unix))]
    {
        let _ = (path, now);
        false
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::path::Path;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::{Duration, SystemTime};

    use super::{
        LaunchFocus, LaunchPlan, RESTART_FAILED, Relaunch, SETTLED, bundle_contents,
        installed_version, open_arguments,
    };

    const LIST: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\"><dict>\
        <key>CFBundleExecutable</key><string>Lervo</string>\
        <key>CFBundleShortVersionString</key><string>0.16.0</string></dict></plist>";

    /// A bundle's `Contents/` in a new temporary directory, with `list` and an executable `Lervo`.
    fn bundle(list: &str, mode: u32) -> std::path::PathBuf {
        use std::os::unix::fs::PermissionsExt;
        static NEXT: AtomicU32 = AtomicU32::new(0);
        // Tests run in parallel, so each bundle takes its own number.
        let root = std::env::temp_dir().join(format!(
            "lervo-app-update-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&root);
        let contents = root.join("Lervo.app/Contents");
        std::fs::create_dir_all(contents.join("MacOS")).unwrap_or_else(|e| panic!("{e}"));
        std::fs::write(contents.join("Info.plist"), list).unwrap_or_else(|e| panic!("{e}"));
        let program = contents.join("MacOS/Lervo");
        std::fs::write(&program, "#!/bin/sh\n").unwrap_or_else(|e| panic!("{e}"));
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(mode))
            .unwrap_or_else(|e| panic!("{e}"));
        contents
    }

    fn later() -> SystemTime {
        SystemTime::now() + SETTLED + Duration::from_secs(1)
    }

    #[test]
    fn a_bundled_executable_reads_its_bundles_contents() {
        assert_eq!(
            bundle_contents(Path::new("/Applications/Lervo.app/Contents/MacOS/Lervo")),
            Some(Path::new("/Applications/Lervo.app/Contents").to_path_buf())
        );
    }

    #[test]
    fn an_executable_outside_a_bundle_has_no_contents() {
        assert_eq!(
            bundle_contents(Path::new("/repo/apps/ade/target/debug/Lervo")),
            None
        );
        assert_eq!(bundle_contents(Path::new("/Lervo")), None);
    }

    #[test]
    fn a_settled_bundle_names_its_version() {
        let contents = bundle(LIST, 0o755);
        assert_eq!(
            installed_version(&contents, later()),
            Some("0.16.0".to_owned())
        );
    }

    #[test]
    fn a_bundle_still_being_written_names_none() {
        let contents = bundle(LIST, 0o755);
        assert_eq!(installed_version(&contents, SystemTime::now()), None);
    }

    #[test]
    fn a_bundle_without_a_program_it_can_start_names_none() {
        assert_eq!(installed_version(&bundle(LIST, 0o644), later()), None);
        let contents = bundle(LIST, 0o755);
        std::fs::remove_file(contents.join("MacOS/Lervo")).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(installed_version(&contents, later()), None);
    }

    #[test]
    fn a_list_without_a_readable_version_names_none() {
        let without = LIST.replace(
            "<key>CFBundleShortVersionString</key><string>0.16.0</string>",
            "",
        );
        assert_eq!(installed_version(&bundle(&without, 0o755), later()), None);
        let blank = LIST.replace("0.16.0", " ");
        assert_eq!(installed_version(&bundle(&blank, 0o755), later()), None);
        assert_eq!(installed_version(&bundle("bplist00", 0o755), later()), None);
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
            LaunchPlan::from_arguments(arguments.iter().map(std::ffi::OsString::from))
                .host_restart
                .load(Ordering::SeqCst)
        };
        assert!(planned(&[
            "/Applications/Lervo.app/Contents/MacOS/Lervo",
            "--restart-host"
        ]));
        assert!(!planned(&["/Applications/Lervo.app/Contents/MacOS/Lervo"]));
        assert!(!planned(&["Lervo", "--restart-hosts", "-psn_0_1"]));
    }
}
