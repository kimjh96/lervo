//! Elsewhere no program is replaced inside its process, so none is handed over.

use std::io;

use crate::{HandedProcess, StreamError, StreamProcess};

impl StreamProcess {
    /// No next program can take the process up.
    pub async fn hand(&self) -> Result<HandedProcess, StreamError> {
        Err(io::Error::from(io::ErrorKind::Unsupported).into())
    }

    /// Nothing was handed over.
    pub async fn keep(&self) -> Result<(), StreamError> {
        Ok(())
    }

    /// No last program handed one over.
    pub fn adopt(_handed: HandedProcess) -> Result<Self, StreamError> {
        Err(io::Error::from(io::ErrorKind::Unsupported).into())
    }
}
