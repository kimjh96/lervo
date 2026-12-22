//! The connections that watch every session's status (`sessions.watch`). One task owns the latest
//! status of each session, whether the resident core is outdated, and the watching connections,
//! so they have a single writer (ADE convention, "Encapsulation"); everything else sends it events.
//! The same connections hear which lists changed outside the interface.

use std::collections::{HashMap, HashSet};

use lervo_session_core::ports::ListChange;
use lervo_session_protocol::{HostMessage, Identifier};
use tokio::sync::mpsc;

use crate::messages;
use crate::subscriber::Output;

enum Event {
    /// A session's status changed.
    Status(HostMessage),
    /// A connection watches every session from now on.
    Watch(Output),
    /// A connection closed.
    Unwatch(u64),
    /// Only these sessions still exist; the others' statuses are forgotten.
    Retain(HashSet<Identifier>),
    /// Whether the resident core runs an executable other than the installed one.
    Core(bool),
    /// Whether the resident core was tried and could not be reached.
    Unreachable(CoreReach),
    /// A list the interface shows may have changed outside it.
    Lists(ListChange),
}

/// Sends events to the watch task. Each status change is one event, so the queue stays as small
/// as the rate of status changes.
#[derive(Clone)]
pub(crate) struct WatchSender(mpsc::UnboundedSender<Event>);

impl WatchSender {
    pub(crate) fn status(&self, message: HostMessage) {
        let _ = self.0.send(Event::Status(message));
    }

    /// Sends `output` every session's latest status, then every change.
    pub(crate) fn watch(&self, output: Output) {
        let _ = self.0.send(Event::Watch(output));
    }

    pub(crate) fn unwatch(&self, connection: u64) {
        let _ = self.0.send(Event::Unwatch(connection));
    }

    pub(crate) fn retain(&self, sessions: HashSet<Identifier>) {
        let _ = self.0.send(Event::Retain(sessions));
    }

    /// Reports whether the resident core is outdated; watchers hear only a change.
    pub(crate) fn core(&self, outdated: bool) {
        let _ = self.0.send(Event::Core(outdated));
    }

    /// Reports whether the resident core could not be reached; watchers hear only a change.
    pub(crate) fn core_unreachable(&self, reach: CoreReach) {
        let _ = self.0.send(Event::Unreachable(reach));
    }

    /// Tells every watcher to load a list again. Nothing is kept for a later watcher, which
    /// loads its lists when it connects.
    pub(crate) fn lists(&self, change: ListChange) {
        let _ = self.0.send(Event::Lists(change));
    }
}

/// Starts the watch task. It ends when every sender is gone.
pub(crate) fn spawn() -> WatchSender {
    let (sender, mut events) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut watch = Watch::default();
        while let Some(event) = events.recv().await {
            watch.apply(event);
        }
    });
    WatchSender(sender)
}

/// Whether the resident core answered when it was last tried, or why it did not, as the session
/// host's code when it has one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum CoreReach {
    #[default]
    Reached,
    Unreachable(Option<&'static str>),
}

impl CoreReach {
    /// The `core_unreachable` notice that says this.
    fn notice(self) -> Option<HostMessage> {
        match self {
            Self::Reached => messages::core_unreachable(false, None),
            Self::Unreachable(reason) => messages::core_unreachable(true, reason),
        }
    }
}

#[derive(Default)]
struct Watch {
    statuses: HashMap<Identifier, HostMessage>,
    /// Whether the resident core runs an executable other than the installed one; a new watcher
    /// hears it only when it does.
    core_outdated: bool,
    /// Whether the resident core could be reached; a new watcher hears it only when it was not.
    core_reach: CoreReach,
    connections: Vec<Output>,
}

impl Watch {
    fn apply(&mut self, event: Event) {
        match event {
            Event::Status(message) => {
                let HostMessage::SessionStatusMessage(status) = &message else {
                    return;
                };
                self.statuses
                    .insert(status.session_id.clone(), message.clone());
                self.connections.retain(|output| output.send(&message));
            }
            Event::Watch(output) => {
                self.connections
                    .retain(|watching| watching.connection != output.connection);
                let core = self
                    .core_outdated
                    .then(|| messages::core_outdated(true))
                    .flatten();
                let unreachable = (self.core_reach != CoreReach::Reached)
                    .then(|| self.core_reach.notice())
                    .flatten();
                if self
                    .statuses
                    .values()
                    .chain(&core)
                    .chain(&unreachable)
                    .all(|message| output.send(message))
                {
                    self.connections.push(output);
                }
            }
            Event::Unwatch(connection) => self
                .connections
                .retain(|output| output.connection != connection),
            Event::Retain(sessions) => self
                .statuses
                .retain(|session, _| sessions.contains(session)),
            Event::Core(outdated) if outdated != self.core_outdated => {
                self.core_outdated = outdated;
                if let Some(message) = messages::core_outdated(outdated) {
                    self.connections.retain(|output| output.send(&message));
                }
            }
            Event::Core(_) => {}
            Event::Unreachable(reach) if reach != self.core_reach => {
                self.core_reach = reach;
                if let Some(message) = reach.notice() {
                    self.connections.retain(|output| output.send(&message));
                }
            }
            Event::Unreachable(_) => {}
            Event::Lists(change) => {
                if let Some(message) = messages::lists_changed(&change) {
                    self.connections.retain(|output| output.send(&message));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;
    use std::num::NonZeroU64;

    use lervo_session_core::ports::ListChange;
    use lervo_session_core::signals::Signals;
    use lervo_session_core::status::SessionStatus;
    use lervo_session_protocol::codec::MessageCodec;
    use lervo_session_protocol::{HostMessage, Identifier};
    use tokio::sync::mpsc;

    use super::{CoreReach, Event, Watch};
    use crate::messages;
    use crate::subscriber::{Outgoing, Output};

    fn status(session: &str, value: SessionStatus) -> Event {
        let session = Identifier::try_from(session).unwrap();
        Event::Status(messages::status(
            &session,
            NonZeroU64::MIN,
            value,
            &Signals::default(),
        ))
    }

    #[test]
    fn gives_a_new_watcher_the_latest_statuses_of_live_sessions_then_changes() {
        let codec = MessageCodec::new().unwrap();
        let mut watch = Watch::default();
        watch.apply(status("ses_1", SessionStatus::Working));
        watch.apply(status("ses_2", SessionStatus::Idle));
        watch.apply(Event::Retain(HashSet::from([Identifier::try_from(
            "ses_1",
        )
        .unwrap()])));
        let (sender, mut queue) = mpsc::unbounded_channel();
        watch.apply(Event::Watch(Output::new(7, sender)));
        watch.apply(status("ses_1", SessionStatus::NeedsUser));
        let mut seen = Vec::new();
        while let Ok(Outgoing::Control { payload, .. }) = queue.try_recv() {
            seen.push(format!("{:?}", codec.decode_host(&payload).unwrap()));
        }
        assert_eq!(seen.len(), 2);
        assert!(seen.iter().all(|message| message.contains("ses_1")));
        watch.apply(Event::Unwatch(7));
        assert!(watch.connections.is_empty());
    }

    fn notices(queue: &mut mpsc::UnboundedReceiver<Outgoing>, codec: &MessageCodec) -> Vec<bool> {
        let mut seen = Vec::new();
        while let Ok(Outgoing::Control { payload, .. }) = queue.try_recv() {
            if let HostMessage::NoticeMessage(notice) = codec.decode_host(&payload).unwrap() {
                assert_eq!(notice.code.as_str(), "core_outdated");
                let outdated =
                    serde_json::to_value(&notice.parameters).unwrap()["outdated"].clone();
                seen.push(outdated.as_bool().unwrap());
            }
        }
        seen
    }

    #[test]
    fn tells_every_watcher_that_the_core_could_not_be_reached_until_it_is() {
        let mut watch = Watch::default();
        let (sender, mut queue) = mpsc::unbounded_channel();
        watch.apply(Event::Watch(Output::new(1, sender)));
        let unreached = CoreReach::Unreachable(None);
        for reach in [unreached, unreached, CoreReach::Reached] {
            watch.apply(Event::Unreachable(reach));
        }
        watch.apply(Event::Unreachable(unreached));
        let not_found = CoreReach::Unreachable(Some("core_program_not_found"));
        watch.apply(Event::Unreachable(not_found));
        let (sender, mut later) = mpsc::unbounded_channel();
        watch.apply(Event::Watch(Output::new(2, sender)));
        let codec = MessageCodec::new().unwrap();
        let seen = |queue: &mut mpsc::UnboundedReceiver<Outgoing>| {
            let mut seen = Vec::new();
            while let Ok(Outgoing::Control { payload, .. }) = queue.try_recv() {
                if let HostMessage::NoticeMessage(notice) = codec.decode_host(&payload).unwrap() {
                    assert_eq!(notice.code.as_str(), "core_unreachable");
                    let parameters = serde_json::to_value(&notice.parameters).unwrap();
                    let reason = parameters.get("reason").and_then(|reason| reason.as_str());
                    seen.push((
                        parameters["unreachable"].as_bool().unwrap(),
                        reason.map(str::to_owned),
                    ));
                }
            }
            seen
        };
        let why = Some("core_program_not_found".to_owned());
        assert_eq!(
            seen(&mut queue),
            [
                (true, None),
                (false, None),
                (true, None),
                (true, why.clone())
            ]
        );
        assert_eq!(
            seen(&mut later),
            [(true, why)],
            "a watcher that comes later"
        );
    }

    #[test]
    fn tells_watchers_which_list_changed_and_keeps_nothing_for_a_later_one() {
        let codec = MessageCodec::new().unwrap();
        let mut watch = Watch::default();
        let (early, mut early_queue) = mpsc::unbounded_channel();
        watch.apply(Event::Watch(Output::new(1, early)));
        watch.apply(Event::Lists(ListChange::Workspaces));
        watch.apply(Event::Lists(ListChange::Agents(None)));
        watch.apply(Event::Lists(ListChange::Agents(Some("prj_1".to_owned()))));
        let mut seen = Vec::new();
        while let Ok(Outgoing::Control { payload, .. }) = early_queue.try_recv() {
            let HostMessage::NoticeMessage(notice) = codec.decode_host(&payload).unwrap() else {
                panic!("expected a notice")
            };
            assert_eq!(notice.code.as_str(), "lists_changed");
            seen.push(
                serde_json::to_value(&notice.parameters)
                    .unwrap()
                    .to_string(),
            );
        }
        assert_eq!(
            seen,
            [
                r#"{"list":"workspaces"}"#,
                r#"{"list":"agents"}"#,
                r#"{"list":"agents","projectId":"prj_1"}"#,
            ]
        );

        // A later watcher loads its lists when it connects, so it hears only later changes.
        let (late, mut late_queue) = mpsc::unbounded_channel();
        watch.apply(Event::Watch(Output::new(2, late)));
        assert!(late_queue.try_recv().is_err());
        // A project ID that breaks the protocol's format reaches no one.
        watch.apply(Event::Lists(ListChange::Agents(Some("x".repeat(300)))));
        assert!(early_queue.try_recv().is_err());
    }

    #[test]
    fn tells_watchers_when_the_resident_core_becomes_outdated_and_current_again() {
        let codec = MessageCodec::new().unwrap();
        let mut watch = Watch::default();
        let (early, mut early_queue) = mpsc::unbounded_channel();
        watch.apply(Event::Watch(Output::new(1, early)));
        watch.apply(Event::Core(false));
        assert!(
            notices(&mut early_queue, &codec).is_empty(),
            "a current core says nothing"
        );
        watch.apply(Event::Core(true));
        watch.apply(Event::Core(true));
        assert_eq!(
            notices(&mut early_queue, &codec),
            [true],
            "only a change is told"
        );

        let (late, mut late_queue) = mpsc::unbounded_channel();
        watch.apply(Event::Watch(Output::new(2, late)));
        assert_eq!(
            notices(&mut late_queue, &codec),
            [true],
            "a new watcher hears it at once"
        );

        watch.apply(Event::Core(false));
        assert_eq!(notices(&mut early_queue, &codec), [false]);
        assert_eq!(notices(&mut late_queue, &codec), [false]);
    }
}
