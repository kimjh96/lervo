//! How the tests put a program they start in its place.

use std::os::unix::fs::PermissionsExt;
use std::path::Path;

/// Puts an executable that holds `text` at `program`, as an installer renames a new file over the
/// old one, so a running process keeps the script it started from. The text reaches the file
/// through `cp`, so this process never holds the new file open for writing: Linux does not start a
/// file that any process holds open so (`ETXTBSY`), and a child that a test on another thread
/// forks meanwhile holds what this process does until its `exec`.
pub fn install(program: &Path, text: &str) {
    let name = program.file_name().unwrap().to_string_lossy().into_owned();
    let source = program.with_file_name(format!("{name}.source"));
    let staged = program.with_file_name(format!("{name}.staged"));
    std::fs::write(&source, text).unwrap();
    let copied = std::process::Command::new("cp")
        .arg(&source)
        .arg(&staged)
        .status()
        .unwrap();
    assert!(copied.success(), "{} was not written", staged.display());
    std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::rename(&staged, program).unwrap();
}

/// Puts the stand-in resident process at `program`.
pub fn install_stand_in(program: &Path) {
    let stand_in = format!("{}/tests/fake-resident.sh", env!("CARGO_MANIFEST_DIR"));
    install(program, &std::fs::read_to_string(stand_in).unwrap());
}
