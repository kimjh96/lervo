//! Goes on with the sessions the last program of this process left.

use std::sync::Arc;

use lervo_session_core::ports::Core;
use lervo_session_protocol::Identifier;

use super::record::CarriedSession;
use crate::diagnostics::Field;
use crate::host::Host;
use crate::native::{IndexPlace, adopt};

/// Takes up every session, before the core is reached, and returns how many go on. One that
/// cannot is reported to the core as ended, as after a crash, and its provider ends.
pub(crate) async fn take_up<C: Core>(host: &Arc<Host<C>>, sessions: Vec<CarriedSession>) -> u64 {
    let in_use: Vec<String> = sessions
        .iter()
        .map(|session| session.native.session.clone())
        .collect();
    let mut taken = 0;
    for session in sessions {
        let name = session.native.session.clone();
        let channel = session.channel;
        match take_up_one(host, session, &in_use).await {
            Ok(()) => taken += 1,
            Err(code) => {
                host.diagnostics.record(
                    "session.not_taken_up",
                    &[
                        ("session", Field::Code(&name)),
                        ("code", Field::Code(&code)),
                    ],
                );
                host.claims.release(&name, u64::from(channel));
                if let Ok(session) = Identifier::try_from(name.as_str()) {
                    host.exit_report(&session)(None, None, None);
                }
            }
        }
    }
    taken
}

async fn take_up_one<C: Core>(
    host: &Arc<Host<C>>,
    carried: CarriedSession,
    in_use: &[String],
) -> Result<(), String> {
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
    let handle = tokio::task::spawn_blocking(move || {
        adopt(&*core, native, channel, &indexes, around, on_exit)
    })
    .await
    .map_err(|_| "take_up_stopped".to_owned())?
    .map_err(|error| error.to_string())?;
    host.release_at_end(&session, channel, &handle);
    host.show_kept(session.as_str(), &handle).await;
    let mut registry = host.registry();
    match workspace {
        Some(workspace) => registry.insert(workspace, session, handle),
        None => registry.insert_member(session, handle),
    }
    Ok(())
}
