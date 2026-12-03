//! Names the session host's own build (`build-digest.rs`), which its `welcome` carries.

#[path = "build-digest.rs"]
mod digest;

use std::error::Error;
use std::path::PathBuf;

fn main() -> Result<(), Box<dyn Error>> {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR")?);
    let build = digest::host_build(&manifest.join(".."))?;
    for path in &build.read {
        println!("cargo::rerun-if-changed={}", path.display());
    }
    println!("cargo::rustc-env=LERVO_SESSION_HOST_BUILD={}", build.digest);
    Ok(())
}
