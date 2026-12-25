//! The Lervo session host (ADR-0613): it owns PTYs and provider processes, outlives the
//! interface, and speaks the session-host protocol over an owner-only local socket.

pub mod arguments;
mod carried;
mod carried_limit;
mod claims;
mod clock;
mod command_memory;
mod connection;
mod core_errors;
mod diagnostics;
mod dispatch;
mod holders;
mod host;
mod images;
mod in_place;
mod index;
mod index_damage;
mod items;
mod lifecycle;
pub mod login_path;
mod messages;
mod native;
mod notices;
mod rebuild;
mod registry;
mod reports;
mod resident;
mod rooms;
pub mod serve;
mod session;
mod signals;
mod start_claims;
mod start_failures;
mod start_index;
mod stops;
mod stored_range;
mod subscriber;
pub mod successor;
mod terminal;
mod transcript_mark;
mod transcript_read;
mod turns;
mod watch;

/// Where the session host keeps its state, shared with its clients.
pub use lervo_session_transport::paths;
