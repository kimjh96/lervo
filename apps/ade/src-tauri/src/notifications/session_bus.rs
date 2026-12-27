//! Notifications over the desktop's session bus, as the Desktop Notifications Specification names
//! them (`org.freedesktop.Notifications`).

use std::collections::HashMap;

use tokio::sync::Mutex;
use zbus::{Connection, Variant};

/// The name servers show for the sender.
const APP_NAME: &str = "Lervo";
/// Lets the server decide how long a notification stays.
const SERVER_DECIDES: i32 = -1;

/// The connection every notification goes out on. It stays open, since a server such as GNOME's
/// closes a notification when the connection that sent it goes away.
#[derive(Default)]
pub struct SessionBus(Mutex<Option<Connection>>);

impl SessionBus {
    /// Shows a notification. After a failure the next one opens a new connection.
    pub async fn show(&self, title: &str, body: &str) -> zbus::Result<()> {
        let mut kept = self.0.lock().await;
        let bus = match kept.take() {
            Some(bus) => bus,
            None => Connection::session().await?,
        };
        send(&bus, title, body).await?;
        *kept = Some(bus);
        Ok(())
    }
}

async fn send(bus: &Connection, title: &str, body: &str) -> zbus::Result<()> {
    let replaces = 0_u32;
    let (icon, actions, hints) = ("", Vec::<&str>::new(), HashMap::<&str, Variant<'_>>::new());
    bus.call_method(
        Some("org.freedesktop.Notifications"),
        "/org/freedesktop/Notifications",
        Some("org.freedesktop.Notifications"),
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
