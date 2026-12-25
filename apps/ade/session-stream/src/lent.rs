//! An open file the next program of this same process takes over, such as a held lock. The number
//! that names it is only true inside the process.

use std::fs::File;
use std::io;

use serde::{Deserialize, Serialize};

/// A file the next program inherits, by its number.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct LentFile {
    descriptor: i32,
}

#[cfg(unix)]
mod inherited {
    use std::fs::{File, OpenOptions};
    use std::io;
    use std::os::fd::{AsRawFd, RawFd};

    use nix::fcntl::{FcntlArg, FdFlag, fcntl};
    use nix::unistd::close;

    /// Whether the next program, and every program started from now on, inherits `descriptor`.
    pub(crate) fn inherit(descriptor: RawFd, inherited: bool) -> io::Result<()> {
        let flags = if inherited {
            FdFlag::empty()
        } else {
            FdFlag::FD_CLOEXEC
        };
        fcntl(descriptor, FcntlArg::F_SETFD(flags))?;
        Ok(())
    }

    /// Takes over an inherited descriptor. The system opens it once more by its number, and the
    /// inherited number is closed, so that the file returned is its only holder here. macOS
    /// shares what the number stood for, a lock included; Linux opens it anew, so a lock is free
    /// for a moment and the caller locks it again.
    pub(crate) fn take(descriptor: RawFd, options: &OpenOptions) -> io::Result<File> {
        let file = options.open(format!("/dev/fd/{descriptor}"));
        close(descriptor)?;
        file
    }

    pub(super) fn number(file: &File) -> io::Result<i32> {
        Ok(file.as_raw_fd())
    }
}

/// Only Unix replaces a program inside its process.
#[cfg(not(unix))]
mod inherited {
    use std::fs::{File, OpenOptions};
    use std::io;

    pub(crate) fn inherit(_descriptor: i32, _inherited: bool) -> io::Result<()> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub(crate) fn take(_descriptor: i32, _options: &OpenOptions) -> io::Result<File> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub(super) fn number(_file: &File) -> io::Result<i32> {
        Err(io::ErrorKind::Unsupported.into())
    }
}

#[cfg(unix)]
pub(crate) use inherited::{inherit, take};

impl LentFile {
    /// Lets the next program inherit `file`. `take_back` undoes it.
    pub fn lend(file: &File) -> io::Result<Self> {
        let descriptor = inherited::number(file)?;
        inherited::inherit(descriptor, true)?;
        Ok(Self { descriptor })
    }

    /// No program started from now on inherits `file`.
    pub fn take_back(file: &File) -> io::Result<()> {
        inherited::inherit(inherited::number(file)?, false)
    }

    /// The file, in the program that inherited it, open for writing.
    pub fn take(self) -> io::Result<File> {
        inherited::take(self.descriptor, File::options().write(true))
    }
}
