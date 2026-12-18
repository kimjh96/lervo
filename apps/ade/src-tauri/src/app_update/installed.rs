//! The version the bundle on disk names, once an install has finished writing it.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// How long every file the restart starts must have stood unchanged before the shell names the
/// installed version. An install that copies the bundle file by file is still writing it before
/// then, and an offer then could start a new `Info.plist` beside an old or partial program.
pub(super) const SETTLED: Duration = Duration::from_secs(60);

/// `Contents/` of the bundle whose `Contents/MacOS/` holds `executable`.
pub(super) fn bundle_contents(executable: &Path) -> Option<PathBuf> {
    let programs = executable.parent()?;
    let contents = programs.parent()?;
    (programs.file_name()? == "MacOS" && contents.file_name()? == "Contents")
        .then(|| contents.to_path_buf())
}

/// The version `contents/Info.plist` names, once the list, the program it names, and every other
/// file in `contents/MacOS/`, such as the session host, have settled at `now`. The program must be
/// executable.
pub(super) fn installed_version(contents: &Path, now: SystemTime) -> Option<String> {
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

    use super::{SETTLED, bundle_contents, installed_version};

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
}
