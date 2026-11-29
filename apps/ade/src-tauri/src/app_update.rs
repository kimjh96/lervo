//! Restarting into a newer installed application (ADE session-host protocol, "Restarting into a
//! newer application"). Installing a newer bundle replaces the files under a running window, which
//! keeps running the old code. The shell reads the version the bundle on disk names, so the
//! interface can offer a restart, and relaunches the application through `AppHandle::restart`,
//! which on macOS starts the bundle again through LaunchServices. The session host outlives the
//! window, so a restart ends no session.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Runtime};

/// The running application's version and the one its bundle on disk names.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppVersions {
    pub running: String,
    /// `None` outside a bundle, such as a development build, or when the bundle names no version.
    pub installed: Option<String>,
}

/// The running version and the installed bundle's. The interface compares them.
#[tauri::command]
pub fn app_versions<R: Runtime>(app: AppHandle<R>) -> AppVersions {
    AppVersions {
        running: app.package_info().version.to_string(),
        installed: std::env::current_exe()
            .ok()
            .and_then(|executable| installed_version(&executable)),
    }
}

/// Relaunches the application from its bundle on disk; the interface offers it only when the
/// bundle names a newer version. The returned future never settles, because the process exits.
#[tauri::command]
pub fn app_restart<R: Runtime>(app: AppHandle<R>) {
    app.restart();
}

/// The version the bundle that holds `executable` names in its `Info.plist`.
fn installed_version(executable: &Path) -> Option<String> {
    let text = std::fs::read_to_string(bundle_information(executable)?).ok()?;
    short_version(&text)
}

/// `Contents/Info.plist` of the bundle whose `Contents/MacOS/` holds `executable`.
fn bundle_information(executable: &Path) -> Option<PathBuf> {
    let programs = executable.parent()?;
    let contents = programs.parent()?;
    (programs.file_name()? == "MacOS" && contents.file_name()? == "Contents")
        .then(|| contents.join("Info.plist"))
}

/// `CFBundleShortVersionString` from an XML property list, as the Tauri bundler writes it. A
/// list in another form names no version, so the interface offers nothing.
fn short_version(plist: &str) -> Option<String> {
    let (_, after) = plist.split_once("<key>CFBundleShortVersionString</key>")?;
    let value = after.trim_start().strip_prefix("<string>")?;
    let (version, _) = value.split_once("</string>")?;
    let version = version.trim();
    (!version.is_empty()).then(|| version.to_owned())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{bundle_information, short_version};

    #[test]
    fn a_bundled_executable_reads_its_bundles_information() {
        assert_eq!(
            bundle_information(Path::new("/Applications/Lervo.app/Contents/MacOS/Lervo")),
            Some(Path::new("/Applications/Lervo.app/Contents/Info.plist").to_path_buf())
        );
    }

    #[test]
    fn an_executable_outside_a_bundle_has_no_information() {
        assert_eq!(
            bundle_information(Path::new("/repo/apps/ade/target/debug/Lervo")),
            None
        );
        assert_eq!(bundle_information(Path::new("/Lervo")), None);
    }

    #[test]
    fn reads_the_short_version_from_an_xml_list() {
        let plist = "<plist><dict>\n\t<key>CFBundleName</key>\n\t<string>Lervo</string>\n\t\
                     <key>CFBundleShortVersionString</key>\n\t<string>0.16.0</string>\n</dict></plist>";
        assert_eq!(short_version(plist), Some("0.16.0".to_owned()));
    }

    #[test]
    fn a_list_without_a_readable_short_version_names_none() {
        assert_eq!(short_version("<plist><dict></dict></plist>"), None);
        assert_eq!(
            short_version("<key>CFBundleShortVersionString</key><integer>1</integer>"),
            None
        );
        assert_eq!(
            short_version("<key>CFBundleShortVersionString</key><string> </string>"),
            None
        );
        assert_eq!(short_version("bplist00"), None);
    }
}
