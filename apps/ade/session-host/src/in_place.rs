//! The next program of the session host takes over inside the same process while its sessions run
//! (session-host protocol, "Taking over in place"). `gather` lets every session stand still and
//! replaces the program, `record` is what the last program leaves for the next, and `adopt` goes
//! on from it.

mod adopt;
mod gather;
mod record;
#[cfg(all(test, unix))]
mod tests;

pub(crate) use adopt::take_up;
pub(crate) use gather::InPlace;
pub(crate) use record::{Carried, Record, RecordError};
