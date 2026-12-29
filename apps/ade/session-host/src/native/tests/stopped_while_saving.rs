//! A stop that comes while the session host saves what it is about to ask the core for. The core
//! takes the owner's words as the end of a stop, so it must not be asked for them after one.
#![cfg(unix)]

use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use lervo_session_core::ports::{Decoded, Failure, OwnerMessage, SentImage, StreamDecoder};
use lervo_session_protocol::Identifier;
use lervo_session_stream::family::Inputs;
use tokio::sync::{mpsc, watch};

use super::{STEP, answer, begun, running, until};
use crate::diagnostics::Diagnostics;
use crate::images::PREFIX;
use crate::native::{Ask, FirstInput, Surroundings};
use crate::rooms::{OWNER_STOPPED, Room, RoomWork};
use crate::session::{Command, Delivery, Reply, SessionHandle};
use crate::subscriber::{Outgoing, Output};
use crate::turns::{MessageOutcome, Turns};

/// The bytes of each image, about as many as the protocol lets one carry.
const IMAGE_BYTES: usize = 179_000;

/// A core that takes turns back, and notes what it is asked to encode. It never answers for a
/// message with images.
#[derive(Clone, Default)]
struct TakesReturns(Arc<Mutex<Vec<String>>>);

impl TakesReturns {
    fn asked(&self) -> Vec<String> {
        self.0.lock().unwrap().clone()
    }
}

impl StreamDecoder for TakesReturns {
    async fn send(&mut self, text: &str) -> (Vec<u8>, Vec<Decoded>) {
        self.0.lock().unwrap().push(text.to_owned());
        (format!("{text}\n").into_bytes(), Vec::new())
    }

    async fn send_message(
        &mut self,
        text: &str,
        images: &[SentImage],
        _message: &OwnerMessage,
    ) -> Result<(Vec<u8>, Vec<Decoded>), Failure> {
        let encoded = self.send(text).await;
        if !images.is_empty() {
            std::future::pending::<()>().await;
        }
        Ok(encoded)
    }

    async fn output(&mut self, _bytes: &[u8]) -> Vec<Decoded> {
        Vec::new()
    }

    fn takes_returns(&self) -> bool {
        true
    }
}

/// Holds every save of the turns at `path`: the file each one writes first is a pipe that nobody
/// reads yet.
struct HeldSaves(PathBuf);

impl HeldSaves {
    fn new(path: &Path) -> Self {
        let pipe = path.with_extension("tmp");
        let made = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(made.unwrap().success());
        Self(pipe)
    }

    /// Lets the saves go on. The one that waits fails, as a pipe is no file to keep, and its second
    /// try finds the pipe gone. The pipe stays open as long as the answer lives.
    fn let_go(self) -> File {
        let aside = self.0.with_extension("aside");
        std::fs::rename(&self.0, &aside).unwrap();
        // For both, so opening it waits for nobody.
        let both = OpenOptions::new().read(true).write(true).open(&aside);
        both.unwrap()
    }
}

/// Waits until the save that says the core is asked for `id` began.
async fn until_saving(turns: &Turns, id: &str) {
    let deadline = tokio::time::Instant::now() + STEP;
    let soon = Duration::from_millis(10);
    while let Ok(outcome) = tokio::time::timeout(soon, turns.message_outcome(id)).await {
        assert_eq!(outcome, MessageOutcome::Absent);
        assert!(tokio::time::Instant::now() < deadline, "{id} is not saved");
        tokio::time::sleep(soon).await;
    }
}

struct Scene {
    directory: tempfile::TempDir,
    turns: Arc<Turns>,
    decoder: TakesReturns,
    handle: SessionHandle,
    work: mpsc::UnboundedReceiver<RoomWork>,
    // The session ends with its last sender.
    _ask: watch::Sender<Ask>,
}

impl Scene {
    /// A running session at rest, whose provider keeps what it is given in the file `kept`.
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let turns = Arc::new(Turns::open(directory.path().join("turns.json")).0);
        let decoder = TakesReturns::default();
        let (sender, work) = mpsc::unbounded_channel();
        let (asks, ask) = watch::channel(Ask::GoOn);
        let around = Surroundings {
            watchers: crate::watch::spawn(),
            room: Room {
                work: sender,
                turns: Arc::clone(&turns),
                unnoted: Arc::default(),
            },
            ask,
            inputs: Inputs::default(),
        };
        let launch = running("exec tee \"$0\"", &directory.path().join("kept"));
        let handle = begun(
            directory.path(),
            &launch,
            decoder.clone(),
            around,
            FirstInput::Other,
            Diagnostics::disabled(),
        );
        Self {
            directory,
            turns,
            decoder,
            handle,
            work,
            _ask: asks,
        }
    }

    fn hold_saves(&self) -> HeldSaves {
        HeldSaves::new(&self.directory.path().join("turns.json"))
    }

    async fn says(&self, id: &str, arrived: u64) -> mpsc::UnboundedReceiver<Outgoing> {
        self.shows(id, Vec::new(), arrived).await
    }

    async fn shows(
        &self,
        id: &str,
        images: Vec<SentImage>,
        arrived: u64,
    ) -> mpsc::UnboundedReceiver<Outgoing> {
        let (sender, answers) = mpsc::unbounded_channel();
        let command = Command::Send {
            request: Identifier::try_from("req_1").unwrap(),
            text: format!("words of {id}"),
            images,
            message_id: Some(id.to_owned()),
            arrived,
            pressed_at_ms: 0,
            reply: Reply::new(&Output::new(1, sender)),
        };
        assert!(self.handle.send(command).await);
        answers
    }

    /// Whether an image of a message is kept, or being written.
    fn keeps_images(&self) -> bool {
        let index = self.directory.path().join("indexes/ses_1");
        let files = std::fs::read_dir(index).unwrap();
        files
            .flatten()
            .any(|file| file.file_name().to_string_lossy().starts_with(PREFIX))
    }

    /// Waits until the provider has the words of `id`, and nothing else.
    async fn only_has(&self, id: &str) {
        let kept = self.directory.path().join("kept");
        let words = format!("words of {id}\n");
        until("the provider has the words", || {
            std::fs::read_to_string(&kept).is_ok_and(|text| text == words)
        })
        .await;
    }
}

#[tokio::test]
async fn asks_the_core_for_no_message_stopped_while_it_was_saved() {
    let scene = Scene::new();
    let saves = scene.hold_saves();
    let stopped = scene.says("msg_stopped", scene.turns.arrived()).await;
    until_saving(&scene.turns, "msg_stopped").await;
    assert!(scene.turns.stop("ses_1"));
    let _pipe = saves.let_go();
    let refused = answer(stopped).await;
    assert!(refused.contains("application_timeout"), "{refused}");
    assert_eq!(scene.decoder.asked(), Vec::<String>::new());
    // The interface gives the words back, also when it asks after them later.
    let outcome = scene.turns.message_outcome("msg_stopped").await;
    assert_eq!(outcome, MessageOutcome::Returned);
    assert_eq!(scene.turns.running(), Vec::<String>::new());

    let next = scene.turns.go_on("ses_1");
    let sent = answer(scene.says("msg_next", next.arrived).await).await;
    assert!(sent.contains("session.sent"), "{sent}");
    scene.only_has("msg_next").await;
}

/// The session's thread writes the images, so the stop comes from another one while it does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn asks_the_core_for_no_message_stopped_while_its_images_were_kept() {
    let scene = Scene::new();
    let images = (1..=3).map(|byte| SentImage {
        media_type: "image/png".to_owned(),
        data: STANDARD.encode(vec![byte; IMAGE_BYTES]),
    });
    let arrived = scene.turns.arrived();
    let stopped = scene.shows("msg_stopped", images.collect(), arrived).await;
    let deadline = std::time::Instant::now() + STEP;
    while !scene.keeps_images() {
        assert!(std::time::Instant::now() < deadline, "no image is kept");
        std::hint::spin_loop();
    }
    assert!(scene.turns.stop("ses_1"));
    scene.handle.brake().unwrap().abandon();
    // What the core was asked for before the stop is not at fault.
    let before = scene.decoder.asked();
    let refused = answer(stopped).await;
    assert!(refused.contains("application_timeout"), "{refused}");
    assert_eq!(scene.decoder.asked(), before);
    let outcome = scene.turns.message_outcome("msg_stopped").await;
    assert_eq!(outcome, MessageOutcome::Returned);
    assert_eq!(scene.turns.running(), Vec::<String>::new());
}

/// Also when the owner's next words lifted the stop before the save ended.
#[tokio::test]
async fn asks_the_core_for_no_turn_stopped_while_it_was_saved() {
    let mut scene = Scene::new();
    let saves = scene.hold_saves();
    let turn = Command::Deliver(Delivery {
        delivery_id: "dlv_stopped".to_owned(),
        text: "a delivered turn".to_owned(),
        arrived: scene.turns.arrived(),
    });
    assert!(scene.handle.send(turn).await);
    until_saving(&scene.turns, "dlv_stopped").await;
    assert!(scene.turns.stop("ses_1"));
    let next = scene.turns.go_on("ses_1");
    let _pipe = saves.let_go();
    let back = tokio::time::timeout(STEP, scene.work.recv()).await.unwrap();
    let Some(RoomWork::Unwritten { delivery_id, code }) = back else {
        panic!("the turn goes back");
    };
    assert_eq!((&*delivery_id, &*code), ("dlv_stopped", OWNER_STOPPED));
    assert_eq!(scene.decoder.asked(), Vec::<String>::new());
    assert_eq!(scene.turns.running(), Vec::<String>::new());

    let sent = answer(scene.says("msg_next", next.arrived).await).await;
    assert!(sent.contains("session.sent"), "{sent}");
    scene.only_has("msg_next").await;
}
