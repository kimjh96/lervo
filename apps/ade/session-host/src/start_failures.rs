//! The answer to a session start that failed: which request-failure code and `reason` name the
//! error a provider process's start ran into.

use lervo_session_protocol::{HostMessage, Identifier, RequestFailedMessageCode};
use lervo_session_pty::PtyError;
use lervo_session_stream::StreamError;

use crate::messages;
use crate::native::StartError;

/// The reason for a launch whose working directory is not a directory. Nothing started, and the
/// session host created no directory.
const WORKING_DIRECTORY_UNAVAILABLE: &str = "working_directory_unavailable";

pub(crate) fn start_failed(request: &Identifier, reason: &str) -> HostMessage {
    messages::failed_with(
        request,
        RequestFailedMessageCode::SessionStartFailed,
        &[("reason", Some(reason))],
    )
}

/// A missing program means the provider's CLI is not installed; anything else is the system
/// refusing the PTY or the process.
pub(crate) fn pty_failed(request: &Identifier, error: &PtyError) -> HostMessage {
    match error {
        PtyError::Missing(_) => {
            messages::failed(request, RequestFailedMessageCode::ProviderCliUnavailable)
        }
        PtyError::Unavailable(_) => start_failed(request, "pty_unavailable"),
        PtyError::Spawn(_) => start_failed(request, "spawn_failed"),
        PtyError::WorkingDirectoryUnavailable(_) => {
            start_failed(request, WORKING_DIRECTORY_UNAVAILABLE)
        }
        PtyError::Io(_) => start_failed(request, "io_failed"),
    }
}

pub(crate) fn native_failed(request: &Identifier, error: &StartError) -> HostMessage {
    match error {
        StartError::Process(StreamError::Spawn(error))
            if error.kind() == std::io::ErrorKind::NotFound =>
        {
            messages::failed(request, RequestFailedMessageCode::ProviderCliUnavailable)
        }
        StartError::Process(StreamError::Spawn(_)) => start_failed(request, "spawn_failed"),
        StartError::Process(StreamError::WorkingDirectoryUnavailable(_)) => {
            start_failed(request, WORKING_DIRECTORY_UNAVAILABLE)
        }
        StartError::Process(_) => start_failed(request, "io_failed"),
        StartError::Index(_) | StartError::IndexDirectory(_) => {
            messages::failed(request, RequestFailedMessageCode::ConversationIndexCorrupt)
        }
    }
}
