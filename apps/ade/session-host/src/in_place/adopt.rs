//! Goes on with the sessions the last program of this process left: all of them are taken up
//! before any goes on. What one that goes on says reaches the core, and the core is told once
//! which turns run, so one still missing then would count as cut off and get its turn twice.

use std::sync::Arc;

use lervo_session_core::ports::Core;
use lervo_session_protocol::Identifier;

use super::record::CarriedSession;
use crate::diagnostics::Field;
use crate::host::Host;
use crate::native::{IndexPlace, adopt};
use crate::session::Unheard;

/// The sessions the last program left, once each was tried. None of them does anything yet.
pub(crate) struct TakenUp {
    going_on: Vec<(Identifier, Unheard)>,
    /// Those that could not be taken up.
    ended: Vec<Identifier>,
}

impl TakenUp {
    /// How many sessions go on.
    pub(crate) fn count(&self) -> usize {
        self.going_on.len()
    }

    /// Lets every session go on, and reports each that could not be taken up to the core as
    /// ended, as after a crash.
    pub(crate) async fn go_on<C: Core>(self, host: &Host<C>) {
        for session in self.ended {
            host.exit_report(&session)(None, None, None);
        }
        for (session, adopted) in self.going_on {
            let handle = adopted.handle.clone();
            adopted.go_on();
            host.show_kept(session.as_str(), &handle).await;
        }
    }
}

/// Takes up every session, before the core is reached. The provider of one that cannot be taken
/// up ends.
pub(crate) async fn take_up<C: Core>(
    host: &Arc<Host<C>>,
    sessions: Vec<CarriedSession>,
) -> TakenUp {
    let in_use: Vec<String> = sessions
        .iter()
        .map(|session| session.native.session.clone())
        .collect();
    let mut taken = TakenUp {
        going_on: Vec::new(),
        ended: Vec::new(),
    };
    for session in sessions {
        let name = session.native.session.clone();
        let channel = session.channel;
        match take_up_one(host, session, &in_use).await {
            Ok(session) => taken.going_on.push(session),
            Err(code) => {
                host.diagnostics.record(
                    "session.not_taken_up",
                    &[
                        ("session", Field::Code(&name)),
                        ("code", Field::Code(&code)),
                    ],
                );
                host.claims.release(&name, u64::from(channel));
                taken.ended.extend(Identifier::try_from(name.as_str()));
            }
        }
    }
    taken
}

async fn take_up_one<C: Core>(
    host: &Arc<Host<C>>,
    carried: CarriedSession,
    in_use: &[String],
) -> Result<(Identifier, Unheard), String> {
    let name = |value: &str| Identifier::try_from(value).map_err(|_| "name_invalid".to_owned());
    let session = name(&carried.native.session)?;
    let workspace = carried.workspace.as_deref().map(name).transpose()?;
    let (core, around) = (Arc::clone(&host.core), host.surroundings());
    let on_exit = host.exit_report(&session);
    let indexes = IndexPlace {
        root: host.indexes.clone(),
        in_use: in_use.to_vec(),
        diagnostics: host.diagnostics.clone(),
    };
    let (native, channel) = (carried.native, carried.channel);
    let adopted = tokio::task::spawn_blocking(move || {
        adopt(&*core, native, channel, &indexes, around, on_exit)
    })
    .await
    .map_err(|_| "take_up_stopped".to_owned())?
    .map_err(|error| error.to_string())?;
    let handle = adopted.handle.clone();
    host.release_at_end(&session, channel, &handle);
    let mut registry = host.registry();
    match workspace {
        Some(workspace) => registry.insert(workspace, session.clone(), handle),
        None => registry.insert_member(session.clone(), handle),
    }
    Ok((session, adopted))
}
