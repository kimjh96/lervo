//! A running process that outlives the program that started it. A session host that replaces its
//! own program in place keeps its process number, so its children stay its children; what the new
//! program needs is the numbers of their pipes, and that those stay open across the replacement.

use serde::{Deserialize, Serialize};

#[cfg(unix)]
mod unix;
#[cfg(not(unix))]
mod unsupported;

#[cfg(unix)]
pub(crate) use unix::Adopted;

/// A running process as the next program finds it: only true inside the same process.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandedProcess {
    pid: u32,
    run: String,
    /// `None` once standard input was closed.
    input: Option<i32>,
    output: i32,
}
