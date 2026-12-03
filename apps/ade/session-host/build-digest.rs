//! The session host's build (Lervo ADE sessions, "Restarting the session host"): a digest of
//! everything its binary is built from, apart from the ADE's shared version. The session host's
//! build script names its own build with it, and the shell's build script the build of the session
//! host it bundles, so the interface offers a restart only when the session host itself changed.
//! A release that changes only the shell, the interface, or a test keeps the same build.
//!
//! It reads the session host crate and every crate it depends on by path: their manifests, build
//! scripts, and `src`, but not `tests`; the protocol documents the protocol crate embeds; the
//! workspace manifest, whose release profile, edition, and Rust version shape the binary, without
//! its shared version line; the lock file without the version lines of the ADE's own crates; and
//! the toolchain file. FNV-1a tells
//! builds apart; it is no security boundary.

use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The digest, 16 lowercase hex digits, and every path it read, for `rerun-if-changed`.
pub struct HostBuild {
    pub digest: String,
    pub read: Vec<PathBuf>,
}

/// The build of the session host in the ADE workspace at `workspace` (`apps/ade`).
pub fn host_build(workspace: &Path) -> io::Result<HostBuild> {
    // Paths are hashed from the repository's root, so the checkout's place changes nothing.
    let workspace = workspace.canonicalize()?;
    let root = workspace.join("../..").canonicalize()?;
    let mut crates = BTreeSet::new();
    gather(&workspace.join("session-host"), &mut crates)?;
    let mut files = BTreeSet::new();
    for directory in &crates {
        files.insert(directory.join("Cargo.toml"));
        let script = directory.join("build.rs");
        if script.is_file() {
            files.insert(script);
        }
        sources(&directory.join("src"), &mut files)?;
    }
    let documents = root.join("packages/session-host-contract/generated");
    for entry in fs::read_dir(&documents)? {
        let path = entry?.path();
        if path
            .extension()
            .is_some_and(|extension| extension == "json")
        {
            files.insert(path);
        }
    }
    files.insert(workspace.join("rust-toolchain.toml"));
    let lock = workspace.join("Cargo.lock");
    let manifest = workspace.join("Cargo.toml");
    let mut hash = Fnv::default();
    for file in &files {
        let relative = file.strip_prefix(&root).unwrap_or(file);
        hash.write(relative.to_string_lossy().as_bytes());
        hash.write(&[0]);
        hash.write(&fs::read(file)?);
        hash.write(&[0]);
    }
    hash.write(shared_version_removed(&fs::read_to_string(&manifest)?).as_bytes());
    hash.write(&[0]);
    hash.write(own_versions_removed(&fs::read_to_string(&lock)?).as_bytes());
    let mut read: Vec<PathBuf> = crates.into_iter().collect();
    read.extend([
        documents,
        workspace.join("rust-toolchain.toml"),
        manifest,
        lock,
    ]);
    Ok(HostBuild {
        digest: format!("{:016x}", hash.0),
        read,
    })
}

/// `directory` and every crate its manifest names by path, outside `[dev-dependencies]`.
fn gather(directory: &Path, crates: &mut BTreeSet<PathBuf>) -> io::Result<()> {
    let directory = directory.canonicalize()?;
    if !crates.insert(directory.clone()) {
        return Ok(());
    }
    let manifest = fs::read_to_string(directory.join("Cargo.toml"))?;
    let mut testing = false;
    for line in manifest.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            testing = line.starts_with("[dev-dependencies");
            continue;
        }
        if testing {
            continue;
        }
        if let Some(path) = line
            .split("path = \"")
            .nth(1)
            .and_then(|rest| rest.split('"').next())
        {
            let dependency = directory.join(path);
            if dependency.join("Cargo.toml").is_file() {
                gather(&dependency, crates)?;
            }
        }
    }
    Ok(())
}

fn sources(directory: &Path, files: &mut BTreeSet<PathBuf>) -> io::Result<()> {
    if !directory.is_dir() {
        return Ok(());
    }
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        // A file the system leaves, such as `.DS_Store`, is not a source.
        if path
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with('.'))
        {
            continue;
        }
        if path.is_dir() {
            sources(&path, files)?;
        } else {
            files.insert(path);
        }
    }
    Ok(())
}

/// The workspace manifest without the `version` line of `[workspace.package]`, the ADE's one version
/// (ADR-0615), which every release changes whether or not the session host did.
fn shared_version_removed(manifest: &str) -> String {
    let mut kept = String::with_capacity(manifest.len());
    let mut shared = false;
    for line in manifest.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            shared = trimmed == "[workspace.package]";
        } else if shared && trimmed.starts_with("version") {
            continue;
        }
        kept.push_str(line);
        kept.push('\n');
    }
    kept
}

/// The lock file without the version line of each ADE crate (`lervo-*`), which every release
/// changes whether or not the session host did.
fn own_versions_removed(lock: &str) -> String {
    let mut kept = String::with_capacity(lock.len());
    let mut own = false;
    for line in lock.lines() {
        if own && line.starts_with("version = ") {
            own = false;
            continue;
        }
        own = line.starts_with("name = \"lervo-");
        kept.push_str(line);
        kept.push('\n');
    }
    kept
}

struct Fnv(u64);

impl Default for Fnv {
    fn default() -> Self {
        Self(0xcbf2_9ce4_8422_2325)
    }
}

impl Fnv {
    fn write(&mut self, bytes: &[u8]) {
        for byte in bytes {
            self.0 ^= u64::from(*byte);
            self.0 = self.0.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
}
