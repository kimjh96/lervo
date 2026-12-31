//! One resident process: its pipes, the requests waiting on it, and the stream decoders that hold
//! it (ADE core link, "Transport"). Its end is watched in `exit`.

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use lervo_session_core::ports::CoreErrors;
use lervo_session_protocol::core_link::{CoreLinkCodec, CoreLinkResponse};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::ChildStderr;
use tokio::sync::{mpsc, oneshot};

use crate::band;
use crate::calls::Unasked;
use crate::events;
use crate::exit::{self, Ended, Watched};
use crate::program::ProgramIdentity;
use crate::sinks::Sinks;

/// Bytes in one response line. A response carries at most 4,096 events or 1 MiB of input.
const MAX_RESPONSE_LINE_BYTES: usize = 16 * 1024 * 1024;
const REQUEST_QUEUE: usize = 256;
/// Bytes of a process's standard error handed on at once.
const ERRORS_CHUNK_BYTES: usize = 8 * 1024;

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<CoreLinkResponse>>>>;

/// One running resident process. Dropping it closes the process's input, so the process ends
/// after recording what it holds; its watch kills one that has not ended after a grace.
pub(crate) struct Process {
    /// Which start of the resident process this is, counting from 1.
    pub(crate) generation: u64,
    /// The executable the process was started from.
    pub(crate) identity: Option<ProgramIdentity>,
    /// The process's number, while the system still knew it at the start.
    pid: Option<u32>,
    requests: mpsc::Sender<String>,
    pending: Pending,
    /// Cleared by the reader when the process ends, before it fails the waiting requests.
    alive: Arc<AtomicBool>,
    /// Pins that keep the process running: a stream decoder's request on its way, or its turn.
    holders: AtomicUsize,
    /// The pins among `holders` that hold a turn, whose state another process would lack.
    turns: AtomicUsize,
    /// Tells the process's watch that the session host let it go.
    released: Option<oneshot::Sender<bool>>,
}

impl Process {
    /// Starts `program` with `arguments` as generation `generation`, answering through `codec`
    /// and reporting what it sends unasked to `unasked`. Its standard error goes where
    /// `sinks` names, or nowhere, and its end is reported there.
    pub(crate) fn start(
        program: &str,
        arguments: &[String],
        codec: Arc<CoreLinkCodec>,
        generation: u64,
        identity: Option<ProgramIdentity>,
        sinks: &Arc<Sinks>,
        unasked: Unasked,
    ) -> std::io::Result<Self> {
        let errors = sinks.errors();
        let mut child = band::command(program)
            .args(arguments)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(if errors.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .kill_on_drop(true)
            .spawn()?;
        let missing = || std::io::Error::other("resident_pipe_missing");
        let stdin = child.stdin.take().ok_or_else(missing)?;
        let stdout = child.stdout.take().ok_or_else(missing)?;
        let (requests, queue) = mpsc::channel::<String>(REQUEST_QUEUE);
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let alive = Arc::new(AtomicBool::new(true));
        tokio::spawn(write(queue, stdin));
        let reader = tokio::spawn(read(
            stdout,
            codec,
            Arc::clone(&pending),
            Arc::clone(&alive),
            generation,
            unasked,
        ));
        // A pipe nothing reads would stop the process once it is full, so it is read to its end.
        if let (Some(errors), Some(stderr)) = (errors, child.stderr.take()) {
            tokio::spawn(copy_errors(stderr, generation, errors));
        }
        let (released, release) = oneshot::channel();
        let pid = child.id();
        // The watch owns the process from here. Without a runtime it is dropped with the
        // process, which is killed then.
        tokio::spawn(exit::watch(Watched {
            pid,
            child,
            generation,
            started: Instant::now(),
            reader,
            released: release,
            sinks: Arc::clone(sinks),
        }));
        Ok(Self {
            generation,
            identity,
            pid,
            requests,
            pending,
            alive,
            holders: AtomicUsize::new(0),
            turns: AtomicUsize::new(0),
            released: Some(released),
        })
    }

    /// The number of the process while it runs.
    pub(crate) fn running_pid(&self) -> Option<u32> {
        self.pid.filter(|_| self.is_alive())
    }

    pub(crate) fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    /// Whether no request waits on the process and no stream decoder holds it.
    pub(crate) fn is_idle(&self) -> bool {
        self.holders.load(Ordering::Acquire) == 0 && lock(&self.pending).is_empty()
    }

    /// What keeps the process from being idle: the stream decoders in a turn on it, the pins that
    /// carry only a decoder's request, and the requests that wait for its answer. A request pin
    /// holds the process from before its request is sent until its answer is read, so a sent one
    /// also counts as waiting. All three are 0 exactly when the process is idle.
    pub(crate) fn load(&self) -> (u64, u64, u64) {
        let count = |value: usize| u64::try_from(value).unwrap_or(u64::MAX);
        let turns = self.turns.load(Ordering::Acquire);
        let holders = self.holders.load(Ordering::Acquire);
        (
            count(turns),
            count(holders.saturating_sub(turns)),
            count(lock(&self.pending).len()),
        )
    }

    pub(crate) fn hold(&self) {
        self.holders.fetch_add(1, Ordering::AcqRel);
    }

    /// A held pin now holds a turn.
    pub(crate) fn hold_turn(&self) {
        self.turns.fetch_add(1, Ordering::AcqRel);
    }

    /// A pin dropped; `turn` says whether it held a turn.
    pub(crate) fn release(&self, turn: bool) {
        let less = |held: usize| held.checked_sub(1);
        if turn {
            let _ = self
                .turns
                .try_update(Ordering::AcqRel, Ordering::Acquire, less);
        }
        let _ = self
            .holders
            .try_update(Ordering::AcqRel, Ordering::Acquire, less);
    }

    /// Sends `line` as request `id` and returns where its answer arrives, or `None` when the
    /// process has ended.
    pub(crate) async fn send(
        &self,
        id: u64,
        line: String,
    ) -> Option<oneshot::Receiver<CoreLinkResponse>> {
        let (sender, answer) = oneshot::channel();
        lock(&self.pending).insert(id, sender);
        // The reader may have ended between a caller's check and the insert.
        if !self.is_alive() || self.requests.send(line).await.is_err() {
            lock(&self.pending).remove(&id);
            return None;
        }
        Some(answer)
    }

    /// Forgets request `id`, so a late answer finds no entry and is dropped.
    pub(crate) fn forget(&self, id: u64) {
        lock(&self.pending).remove(&id);
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        // The writer ends with `requests`, which drops after this, and closes the process's input.
        // The watch then gives the process a grace to end, and says whether it was lost before.
        if let Some(released) = self.released.take() {
            let _ = released.send(self.is_alive());
        }
    }
}

/// Hands on what the process writes to standard error, a chunk at a time, until its end.
async fn copy_errors(mut stderr: ChildStderr, generation: u64, errors: CoreErrors) {
    let mut chunk = vec![0_u8; ERRORS_CHUNK_BYTES];
    while let Ok(read) = stderr.read(&mut chunk).await {
        let Some(written) = chunk.get(..read).filter(|written| !written.is_empty()) else {
            break;
        };
        errors(generation, written);
    }
}

async fn write(mut queue: mpsc::Receiver<String>, mut stdin: tokio::process::ChildStdin) {
    while let Some(line) = queue.recv().await {
        let written = async {
            stdin.write_all(line.as_bytes()).await?;
            stdin.write_all(b"\n").await?;
            stdin.flush().await
        };
        if written.await.is_err() {
            break;
        }
    }
}

async fn read(
    stdout: tokio::process::ChildStdout,
    codec: Arc<CoreLinkCodec>,
    routes: Pending,
    alive: Arc<AtomicBool>,
    generation: u64,
    unasked: Unasked,
) -> Ended {
    let mut reader = BufReader::new(stdout);
    let mut line = Vec::new();
    // Whether the reader stopped on a message it could not accept, not at the output's end.
    let mut broken = true;
    loop {
        line.clear();
        let read = (&mut reader)
            .take(MAX_RESPONSE_LINE_BYTES as u64)
            .read_until(b'\n', &mut line)
            .await;
        let Ok(read) = read else { break };
        if read == 0 {
            broken = false;
            break;
        }
        if line.last() != Some(&b'\n') {
            // A last line without its end is the output's end too, unless it is too long.
            broken = line.len() >= MAX_RESPONSE_LINE_BYTES;
            break;
        }
        let Ok(text) = std::str::from_utf8(&line) else {
            break;
        };
        let Ok(response) = codec.decode_response(text.trim_end()) else {
            break;
        };
        let id = match response {
            // The two messages that answer no request.
            CoreLinkResponse::CoreChangedMessage(changed) => {
                unasked
                    .changes
                    .heard(generation, events::list_change(changed));
                continue;
            }
            CoreLinkResponse::CoreTurnsMessage(message) => {
                let deliveries = message.deliveries.into_iter().map(events::room_delivery);
                unasked.calls.heard(generation, deliveries.collect());
                continue;
            }
            CoreLinkResponse::CoreNoticesMessage(message) => {
                let notices = message.notices.into_iter().map(events::notice);
                unasked.calls.said(notices.collect());
                continue;
            }
            CoreLinkResponse::CoreResultResponse(ref response) => response.id.get(),
            CoreLinkResponse::CoreFailedResponse(ref response) => response.id.get(),
            CoreLinkResponse::DecoderDecodedResponse(ref response) => response.id.get(),
            CoreLinkResponse::TranscriptPageResponse(ref response) => response.id.get(),
        };
        if let Some(answer) = lock(&routes).remove(&id) {
            let _ = answer.send(response);
        }
    }
    // The process ended or broke the protocol: every waiting request fails, and the next request
    // starts a new process.
    alive.store(false, Ordering::Release);
    let mut waiting = lock(&routes);
    let in_flight = waiting.len();
    waiting.clear();
    drop(waiting);
    unasked.changes.ended(generation);
    unasked.calls.ended(generation);
    Ended { in_flight, broken }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}
