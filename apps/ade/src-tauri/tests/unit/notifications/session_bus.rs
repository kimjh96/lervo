use std::collections::HashMap;
use std::os::unix::net::UnixStream;

use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use zbus::{Guid, OwnedVariant, connection::Builder};

use super::*;

type Shown = (String, u32, String, String, i32);

/// A notification server that hands on what it was asked to show, and refuses an empty title.
struct Server(UnboundedSender<Shown>);

#[zbus::interface(name = "org.freedesktop.Notifications")]
impl Server {
    #[allow(
        clippy::too_many_arguments,
        reason = "the specification's own parameters"
    )]
    fn notify(
        &self,
        app: String,
        replaces: u32,
        _icon: String,
        title: String,
        body: String,
        _actions: Vec<String>,
        _hints: HashMap<String, OwnedVariant>,
        stays_ms: i32,
    ) -> zbus::fdo::Result<u32> {
        if title.is_empty() {
            return Err(zbus::fdo::Error::InvalidArgs("no title".to_owned()));
        }
        let _ = self.0.send((app, replaces, title, body, stays_ms));
        Ok(1)
    }
}

/// A bus already connected to a server, the server's end of it, and what the server shows.
async fn connected() -> (SessionBus, Connection, UnboundedReceiver<Shown>) {
    let (ours, theirs) = UnixStream::pair().expect("a socket pair");
    let (shows, shown) = unbounded_channel();
    let server = Builder::unix_stream(theirs)
        .server(Guid::generate())
        .p2p()
        .serve_at("/org/freedesktop/Notifications", Server(shows))
        .build();
    let client = Builder::unix_stream(ours).p2p().build();
    let (server, client) = tokio::try_join!(server, client).expect("both ends connect");
    (SessionBus(Mutex::new(Some(client))), server, shown)
}

#[tokio::test]
async fn shows_each_notification_apart_on_the_connection_it_keeps() {
    let (bus, _server, mut shown) = connected().await;
    for title in ["Fix the login", "Fix the logout"] {
        bus.show(title, "The agent finished its turn")
            .await
            .expect("shown");
        let expected = (
            "Lervo".to_owned(),
            0,
            title.to_owned(),
            "The agent finished its turn".to_owned(),
            -1,
        );
        assert_eq!(shown.recv().await, Some(expected));
        assert!(bus.0.lock().await.is_some());
    }
}

#[tokio::test]
async fn a_refusal_is_answered_and_lets_the_connection_go() {
    let (bus, _server, _shown) = connected().await;
    assert!(bus.show("", "The agent finished its turn").await.is_err());
    assert!(bus.0.lock().await.is_none());
}
