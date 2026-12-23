//! The commands the interface invokes. They only relay; every decision stays in the session host
//! and the Lervo core.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as SyncMutex};

use lervo_session_protocol::ClientMessage;
use lervo_session_transport::client::ClientIdentity;
use lervo_session_transport::paths::Layout;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;

use crate::host_link::{self, Event, Outgoing};
use crate::host_program::HostProgram;
use crate::inbox::Inbox;

/// The event that tells the interface to call `host_take`. It carries nothing, so every signal is
/// the same script (`inbox`).
const HOST_WAITING: &str = "host-waiting";

/// The relay's state: how to reach the session host, the queue of the live connection, and the
/// session host process that connection reached, with the connection's number.
pub struct Relay {
    pub program: Option<HostProgram>,
    pub layout: Option<Layout>,
    pub outgoing: Mutex<Option<tokio::sync::mpsc::Sender<Outgoing>>>,
    pub peer: Arc<SyncMutex<Option<(u64, i32)>>>,
    pub connections: AtomicU64,
    pub inbox: Inbox,
}

impl Relay {
    pub fn new(program: Option<HostProgram>, layout: Option<Layout>) -> Self {
        Self {
            program,
            layout,
            outgoing: Mutex::new(None),
            peer: Arc::new(SyncMutex::new(None)),
            connections: AtomicU64::new(0),
            inbox: Inbox::default(),
        }
    }
}

/// Records the session host process of connection `connection`, or forgets it when the
/// connection that recorded it ends; a newer connection's process stays.
fn note_peer(peer: &SyncMutex<Option<(u64, i32)>>, connection: u64, process: Option<i32>) {
    if let Ok(mut current) = peer.lock() {
        match process {
            Some(process) => *current = Some((connection, process)),
            None if current.is_some_and(|(owner, _)| owner == connection) => *current = None,
            None => {}
        }
    }
}

/// Leaves `message` of connection `connection` for the interface, and signals when it is the first.
fn deliver(app: &AppHandle, connection: u64, message: Value) {
    if app.state::<Relay>().inbox.put(connection, message)
        && let Err(error) = app.emit(HOST_WAITING, ())
    {
        eprintln!("lervo: the interface could not be told that messages wait: {error}");
    }
}

/// Connects to the session host and answers the connection's number, which `host_take` takes its
/// messages with. After the handshake, `{"kind": "host.identified"}` names the session host's version and the shell's, the build of the
/// session host the shell bundles (empty when unknown), and whether `host_replace` can end it.
/// `{"kind": "host.disconnected"}` ends each connection; the interface then calls this again.
#[tauri::command]
pub async fn host_connect(app: AppHandle, relay: State<'_, Relay>) -> Result<u64, String> {
    let (Some(program), Some(layout)) = (relay.program.clone(), relay.layout.clone()) else {
        return Err("session_host_unavailable".to_owned());
    };
    let (sender, receiver) = host_link::outgoing_queue();
    *relay.outgoing.lock().await = Some(sender);
    let identity = ClientIdentity {
        name: "lervo-ade".to_owned(),
        version: env!("CARGO_PKG_VERSION").to_owned(),
    };
    let connection = relay.connections.fetch_add(1, Ordering::Relaxed) + 1;
    let (peer, ended_peer) = (Arc::clone(&relay.peer), Arc::clone(&relay.peer));
    relay.inbox.open(connection);
    tauri::async_runtime::spawn(async move {
        let receiving = app.clone();
        let events = move |event| match event {
            Event::Identified(facts) => {
                note_peer(&peer, connection, facts.process);
                let identified = json!({
                    "kind": "host.identified",
                    "hostVersion": facts.version,
                    "appVersion": env!("CARGO_PKG_VERSION"),
                    "hostBuild": env!("LERVO_SESSION_HOST_BUILD"),
                    "replaceable": facts.process.is_some(),
                });
                deliver(&receiving, connection, identified);
            }
            Event::Control(message) => {
                if let Ok(value) = serde_json::to_value(message) {
                    deliver(&receiving, connection, value);
                }
            }
        };
        // The reason names a transport or validation rule, never a message body.
        if let Err(error) = host_link::run(program, layout, identity, receiver, events).await {
            eprintln!("lervo: the session host connection ended: {error}");
        }
        note_peer(&ended_peer, connection, None);
        deliver(&app, connection, json!({ "kind": "host.disconnected" }));
    });
    Ok(connection)
}

/// The messages of connection `connection` after the first `received`, in order; the interface has
/// those, so the shell lets them go. It runs off the main thread, which draws the window.
#[tauri::command(async)]
pub fn host_take(relay: State<'_, Relay>, connection: u64, received: usize) -> Vec<Value> {
    relay.inbox.take(connection, received)
}

/// Ends the session host the live connection reached, with its sessions, so that the next
/// connection starts the session host beside the shell. The interface asks the user first.
#[tauri::command]
pub fn host_replace(relay: State<'_, Relay>) -> Result<(), String> {
    let peer = relay.peer.lock().ok().and_then(|mut peer| peer.take());
    let (_, process) = peer.ok_or("host_replace_unavailable")?;
    crate::host_program::terminate(process).map_err(|_| "host_replace_failed".to_owned())
}

/// Sends one control message. The session host validates it again on receipt.
#[tauri::command]
pub async fn host_send(relay: State<'_, Relay>, message: Value) -> Result<(), String> {
    let message: ClientMessage =
        serde_json::from_value(message).map_err(|_| "message_invalid".to_owned())?;
    send(&relay, Outgoing::Control(message)).await
}

async fn send(relay: &Relay, item: Outgoing) -> Result<(), String> {
    let sender = relay.outgoing.lock().await.clone();
    match sender {
        Some(sender) => sender
            .send(item)
            .await
            .map_err(|_| "session_host_unavailable".to_owned()),
        None => Err("session_host_unavailable".to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::note_peer;

    #[test]
    fn an_ended_connection_forgets_only_its_own_process() {
        let peer = Mutex::new(None);
        note_peer(&peer, 1, Some(100));
        note_peer(&peer, 2, Some(200));
        note_peer(&peer, 1, None);
        assert_eq!(
            *peer.lock().unwrap_or_else(|e| e.into_inner()),
            Some((2, 200))
        );
        note_peer(&peer, 2, None);
        assert_eq!(*peer.lock().unwrap_or_else(|e| e.into_inner()), None);
    }
}
