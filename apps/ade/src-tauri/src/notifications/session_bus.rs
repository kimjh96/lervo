//! Notifications over the desktop's session bus, as the Desktop Notifications Specification names
//! them (`org.freedesktop.Notifications`).

use std::{collections::HashMap, future::Future, io, time::Duration};

use tokio::{sync::Mutex, time::timeout};
use zbus::{Connection, Variant};

/// Where the specification puts the server: its name on the bus, which its interface shares, and the
/// object that answers.
const SERVER: &str = "org.freedesktop.Notifications";
const SERVER_PATH: &str = "/org/freedesktop/Notifications";
/// The name servers show for the sender.
const APP_NAME: &str = "Lervo";
/// Lets the server decide how long a notification stays.
const SERVER_DECIDES: i32 = -1;
/// How long one notification may take, from opening the bus to the server's answer. It leaves time
/// for a server the bus starts on demand, and ends one that never answers, which would otherwise
/// hold back every notification after it.
const ANSWERED_WITHIN: Duration = Duration::from_secs(10);

/// The connection every notification goes out on. It stays open, since a server such as GNOME's
/// closes a notification when the connection that sent it goes away.
#[derive(Default)]
pub struct SessionBus(Mutex<Option<Connection>>);

impl SessionBus {
    /// Shows a notification. After a failure, no answer in time included, the next one opens a new
    /// connection.
    pub async fn show(&self, title: &str, body: &str) -> zbus::Result<()> {
        self.show_on(Connection::session(), title, body).await
    }

    /// Shows a notification on the kept connection, or on the one `opening` gives when none is kept.
    async fn show_on(
        &self,
        opening: impl Future<Output = zbus::Result<Connection>>,
        title: &str,
        body: &str,
    ) -> zbus::Result<()> {
        let mut kept = self.0.lock().await;
        let held = kept.take();
        let sent = async {
            let bus = match held {
                Some(bus) => bus,
                None => opening.await?,
            };
            send(&bus, title, body).await?;
            Ok(bus)
        };
        let bus = timeout(ANSWERED_WITHIN, sent)
            .await
            .unwrap_or_else(|_| Err(no_answer()))?;
        *kept = Some(bus);
        Ok(())
    }
}

fn no_answer() -> zbus::Error {
    let waited = format!("no answer within {} s", ANSWERED_WITHIN.as_secs());
    io::Error::new(io::ErrorKind::TimedOut, waited).into()
}

async fn send(bus: &Connection, title: &str, body: &str) -> zbus::Result<()> {
    let replaces = 0_u32;
    let (icon, actions, hints) = ("", Vec::<&str>::new(), HashMap::<&str, Variant<'_>>::new());
    bus.call_method(
        Some(SERVER),
        SERVER_PATH,
        Some(SERVER),
        "Notify",
        &(
            APP_NAME,
            replaces,
            icon,
            title,
            body,
            actions,
            hints,
            SERVER_DECIDES,
        ),
    )
    .await?;
    Ok(())
}

#[cfg(test)]
#[path = "../../tests/unit/notifications/session_bus.rs"]
mod tests;
