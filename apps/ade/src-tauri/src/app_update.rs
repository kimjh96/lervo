//! Restarting into a newer installed application (ADE session-host protocol, "Restarting into a
//! newer application"). Installing a newer bundle replaces the files under a running window, which
//! keeps running the old code. The shell reads the version the bundle on disk names, so the
//! interface can offer a restart, and relaunches the bundle through LaunchServices. The session
//! host outlives the window, so a restart ends no session. A restart that also brings a newer
//! session host passes `--restart-host` to the new instance, which then restarts the session host
//! once ("One restart for both").

mod installed;
mod relaunch;

use std::process::{Command, Stdio};
use std::time::SystemTime;

use serde::Serialize;
use tauri::{AppHandle, Runtime, State};

use installed::{bundle_contents, installed_version};
use relaunch::RESTART_FAILED;
pub use relaunch::{LaunchPlan, Relaunch};

/// The running application's version and the one its bundle on disk names.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppVersions {
    pub running: String,
    /// `None` outside a bundle, such as a development build, while the bundle's files changed
    /// within `installed::SETTLED`, and when the bundle names no version or no program it can start.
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
    plan.planned()
}

/// Ends the plan once the interface has handled it, so a reloaded page restarts nothing.
#[tauri::command]
pub fn app_clear_planned_host_restart(plan: State<'_, LaunchPlan>) {
    plan.clear();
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
