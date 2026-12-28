use std::collections::HashMap;
use std::future::pending;
use std::os::unix::net::UnixStream;

use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use zbus::{Guid, OwnedVariant, connection::Builder};

use super::*;

type Shown = (String, u32, String, String, i32);

/// The title the server below never answers.
const UNANSWERED: &str = "Unanswered";
const BODY: &str = "The agent finished its turn";

/// A notification server that hands on what it was asked to show, refuses an empty title, and never
/// answers `UNANSWERED`.
struct Server(UnboundedSender<Shown>);

#[zbus::interface(name = "org.freedesktop.Notifications")]
impl Server {
    #[allow(
        clippy::too_many_arguments,
        reason = "the specification's own parameters"
    )]
    async fn notify(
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
        if title == UNANSWERED {
            pending::<()>().await;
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
        .serve_at(SERVER_PATH, Server(shows))
        .build();
    let client = Builder::unix_stream(ours).p2p().build();
    let (server, client) = tokio::try_join!(server, client).expect("both ends connect");
    (SessionBus(Mutex::new(Some(client))), server, shown)
}

#[tokio::test]
async fn shows_each_notification_apart_on_the_connection_it_keeps() {
    let (bus, _server, mut shown) = connected().await;
    for title in ["Fix the login", "Fix the logout"] {
        bus.show(title, BODY).await.expect("shown");
        let expected = ("Lervo".to_owned(), 0, title.to_owned(), BODY.to_owned(), -1);
        assert_eq!(shown.recv().await, Some(expected));
        assert!(bus.0.lock().await.is_some());
    }
}

#[tokio::test]
async fn a_refusal_is_answered_and_lets_the_connection_go() {
    let (bus, _server, _shown) = connected().await;
    assert!(bus.show("", BODY).await.is_err());
    assert!(bus.0.lock().await.is_none());
}

/// Runs `showing` on a clock that jumps ahead while nothing else can run, and says how it failed. One
/// that does not end by itself fails here instead of holding the test up.
async fn failure_after_waiting(showing: impl Future<Output = zbus::Result<()>>) -> String {
    tokio::time::pause();
    let ended = timeout(ANSWERED_WITHIN * 2, showing).await;
    tokio::time::resume();
    ended
        .expect("ends by itself")
        .expect_err("no answer")
        .to_string()
}

#[tokio::test]
async fn a_server_that_never_answers_does_not_hold_back_the_next_notification() {
    let (bus, _silent, _shown) = connected().await;
    let failed = failure_after_waiting(bus.show(UNANSWERED, BODY)).await;
    assert!(failed.contains("no answer within 10 s"), "{failed}");

    let (next, _server, mut shown) = connected().await;
    let opening = async { Ok(next.0.into_inner().expect("a new connection")) };
    bus.show_on(opening, "Fix the login", BODY)
        .await
        .expect("shown on the new connection");
    let (_, _, title, ..) = shown.try_recv().expect("the new server showed it");
    assert_eq!(title, "Fix the login");
}

#[tokio::test]
async fn a_bus_that_never_opens_does_not_hold_back_the_next_notification() {
    let bus = SessionBus::default();
    let failed = failure_after_waiting(bus.show_on(pending(), "Fix the login", BODY)).await;
    assert!(failed.contains("no answer within 10 s"), "{failed}");
    assert!(bus.0.try_lock().is_ok());
}
