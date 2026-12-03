//! Builds the shell, and names the build of the session host it bundles
//! (`session-host/build-digest.rs`), so the interface offers a restart only when that changed.

#[path = "../session-host/build-digest.rs"]
mod digest;

use std::path::PathBuf;

fn main() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default());
    // Without a readable session host, the shell names no build, and the interface compares
    // versions as before.
    let build = digest::host_build(&manifest.join("..")).map_or_else(
        |_| String::new(),
        |build| {
            for path in &build.read {
                println!("cargo::rerun-if-changed={}", path.display());
            }
            build.digest
        },
    );
    println!("cargo::rustc-env=LERVO_SESSION_HOST_BUILD={build}");
    tauri_build::build();
}
