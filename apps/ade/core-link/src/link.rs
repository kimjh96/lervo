//! The resident process and the requests in flight to it.

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use lervo_session_core::ports::{ChangeSink, ListChange};
use lervo_session_protocol::core_link::{CoreLinkCodec, CoreLinkResponse};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot};

use crate::events;
use crate::program::{ProgramIdentity, identify};
use crate::watching::Watching;

/// Bytes in one response line. A response carries at most 4,096 events or 1 MiB of input.
const MAX_RESPONSE_LINE_BYTES: usize = 16 * 1024 * 1024;
const REQUEST_QUEUE: usize = 256;

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<CoreLinkResponse>>>>;

/// Why a request got no answer.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum LinkError {
    #[error("core_link_unavailable")]
    Unavailable,
    #[error("core_link_timeout")]
    Timeout,
    /// The resident process a request was meant for has ended, so a newer one would receive it.
    #[error("core_link_replaced")]
    Replaced,
}

/// One running resident process.
struct Connection {
    /// Which start of the resident process this is, counting from 1.
    generation: u64,
    requests: mpsc::Sender<String>,
    pending: Pending,
    /// Cleared by the reader when the process ends, before it fails the waiting requests.
    alive: Arc<AtomicBool>,
    /// The executable the process was started from.
    identity: Option<ProgramIdentity>,
    _child: Child,
}

impl Connection {
    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }
}

/// The resident Lervo process, started on the first request and again after it exits. When the
/// installed `lervo` changes, it is replaced at the next request that allows it, so the session
/// host always reaches the CLI its host runs.
pub struct Link {
    program: String,
    arguments: Vec<String>,
    codec: CoreLinkCodec,
    connection: tokio::sync::Mutex<Option<Connection>>,
    next_id: AtomicU64,
    started: AtomicU64,
    /// Stream decoders in the middle of a turn or a line, whose state a new process would lack.
    busy: AtomicUsize,
    /// Where list changes go; set once, by the session host.
    changes: OnceLock<ChangeSink>,
    /// Which resident process watches the interface's lists.
    watching: Mutex<Watching>,
}

impl Link {
    pub fn new(program: String, arguments: Vec<String>, codec: CoreLinkCodec) -> Self {
        Self {
            program,
            arguments,
            codec,
            connection: tokio::sync::Mutex::new(None),
            next_id: AtomicU64::new(1),
            started: AtomicU64::new(0),
            busy: AtomicUsize::new(0),
            changes: OnceLock::new(),
            watching: Mutex::new(Watching::default()),
        }
    }

    /// Sends list changes to `sink` from now on. Only the first sink is kept.
    pub fn report_changes(&self, sink: ChangeSink) {
        let _ = self.changes.set(sink);
    }

    /// Whether anything hears list changes; without a listener nothing is watched or revived.
    pub fn listening(&self) -> bool {
        self.changes.get().is_some()
    }

    /// Whether to ask the resident process of `generation` to watch the interface's lists:
    /// once per process, and only when something listens.
    pub fn begin_watch(&self, generation: u64) -> bool {
        self.listening() && lock(&self.watching).ask(generation)
    }

    /// Records whether the process of `generation` watches. Once it does, every list reloads:
    /// a change before the watch ran went unseen.
    pub fn end_watch(&self, generation: u64, armed: bool) {
        if lock(&self.watching).answered(generation, armed, Instant::now()) {
            self.report_every_list();
        }
    }

    fn report(&self, change: ListChange) {
        if let Some(sink) = self.changes.get() {
            sink(change);
        }
    }

    pub fn report_every_list(&self) {
        self.report(ListChange::Workspaces);
        self.report(ListChange::Agents(None));
    }

    /// A stream decoder entered a turn or a partial line; the process must stay until it settles.
    pub fn hold(&self) {
        self.busy.fetch_add(1, Ordering::AcqRel);
    }

    /// A stream decoder settled, or ended while it held the process.
    pub fn release(&self) {
        let _ = self
            .busy
            .try_update(Ordering::AcqRel, Ordering::Acquire, |busy| {
                busy.checked_sub(1)
            });
    }

    /// Whether `connection` runs an executable other than the installed one and may be replaced
    /// now: no request waits on it and no stream decoder holds it.
    fn outdated(&self, connection: &Connection) -> bool {
        self.busy.load(Ordering::Acquire) == 0
            && lock(&connection.pending).is_empty()
            && self.runs_outdated(connection)
    }

    /// Whether `connection` is alive and started from an executable other than the one the
    /// program names now. An executable that cannot be identified is never outdated.
    fn runs_outdated(&self, connection: &Connection) -> bool {
        connection.is_alive()
            && identify(&self.program).is_some_and(|now| connection.identity.as_ref() != Some(&now))
    }

    /// Whether the running resident process started from an executable other than the one
    /// installed now, whatever holds it. Without a running process, nothing is outdated: the
    /// next request starts the installed one.
    pub async fn stale(&self) -> bool {
        let guard = self.connection.lock().await;
        guard
            .as_ref()
            .is_some_and(|connection| self.runs_outdated(connection))
    }

    /// The codec that validates the resident process's responses.
    pub fn codec(&self) -> &CoreLinkCodec {
        &self.codec
    }

    /// Sends `request` with a fresh `id` and waits up to `deadline` for its answer, with the
    /// generation of the resident process that answered. With `generation`, it sends only to that
    /// process and fails with `Replaced` once another one runs or would have to start. With
    /// `refresh`, an outdated process is first replaced by one from the installed executable;
    /// when that one cannot start, the old process answers.
    pub async fn request(
        self: &Arc<Self>,
        mut request: serde_json::Map<String, Value>,
        deadline: Duration,
        generation: Option<u64>,
        refresh: bool,
    ) -> Result<(CoreLinkResponse, u64), LinkError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        request.insert("id".to_owned(), Value::from(id));
        let line = Value::Object(request).to_string();
        let (sender, answer) = oneshot::channel();
        let answered_by;
        {
            let mut guard = self.connection.lock().await;
            // Dropping the old connection ends its process.
            if refresh
                && generation.is_none()
                && guard.as_ref().is_some_and(|c| self.outdated(c))
                && let Ok(fresh) = self.start()
            {
                *guard = Some(fresh);
            }
            if !guard.as_ref().is_some_and(Connection::is_alive) {
                if generation.is_some() {
                    return Err(LinkError::Replaced);
                }
                *guard = Some(self.start()?);
            }
            let connection = guard.as_ref().ok_or(LinkError::Unavailable)?;
            if generation.is_some_and(|wanted| wanted != connection.generation) {
                return Err(LinkError::Replaced);
            }
            answered_by = connection.generation;
            lock(&connection.pending).insert(id, sender);
            // The reader may have ended between the check above and the insert.
            if !connection.is_alive() || connection.requests.send(line).await.is_err() {
                lock(&connection.pending).remove(&id);
                return Err(LinkError::Unavailable);
            }
        }
        match tokio::time::timeout(deadline, answer).await {
            Ok(Ok(response)) => Ok((response, answered_by)),
            Ok(Err(_)) => Err(LinkError::Unavailable),
            Err(_) => {
                // A late answer finds no entry and is dropped, so the table stays as large as the
                // requests in flight.
                if let Some(connection) = self.connection.lock().await.as_ref() {
                    lock(&connection.pending).remove(&id);
                }
                Err(LinkError::Timeout)
            }
        }
    }

    fn start(self: &Arc<Self>) -> Result<Connection, LinkError> {
        let identity = identify(&self.program);
        let mut child = Command::new(&self.program)
            .args(&self.arguments)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| LinkError::Unavailable)?;
        let mut stdin = child.stdin.take().ok_or(LinkError::Unavailable)?;
        let stdout = child.stdout.take().ok_or(LinkError::Unavailable)?;
        let (requests, mut queue) = mpsc::channel::<String>(REQUEST_QUEUE);
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));

        tokio::spawn(async move {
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
        });

        let link = Arc::clone(self);
        let routes = Arc::clone(&pending);
        let alive = Arc::new(AtomicBool::new(true));
        let reading = Arc::clone(&alive);
        let generation = self.started.fetch_add(1, Ordering::Relaxed) + 1;
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            let mut line = Vec::new();
            loop {
                line.clear();
                let read = (&mut reader)
                    .take(MAX_RESPONSE_LINE_BYTES as u64)
                    .read_until(b'\n', &mut line)
                    .await;
                let Ok(read) = read else { break };
                if read == 0 || line.last() != Some(&b'\n') {
                    break;
                }
                let Ok(text) = std::str::from_utf8(&line) else {
                    break;
                };
                let Ok(response) = link.codec.decode_response(text.trim_end()) else {
                    break;
                };
                let id = match response {
                    // The one message that answers no request.
                    CoreLinkResponse::CoreChangedMessage(changed) => {
                        link.report(events::list_change(changed));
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
            // The process ended or broke the protocol: every waiting request fails, and the
            // next request starts a new process.
            reading.store(false, Ordering::Release);
            lock(&routes).clear();
            // Its watch ended with it, so what the interface shows may go stale unseen.
            if lock(&link.watching).ended(generation, Instant::now()) {
                link.report_every_list();
            }
        });
        Ok(Connection {
            generation,
            requests,
            pending,
            alive,
            identity,
            _child: child,
        })
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}
