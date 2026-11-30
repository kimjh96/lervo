# Session processes that outlive the session host

Status: `proposed`
As of: 2026-11-30

This page belongs to [the hosts contract](../hosts.md) for [ADR-0688](../../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md). Today the session host starts each provider process as its own child, holds its pipes or its terminal, and kills it when the session host ends. Restarting or upgrading the session host therefore ends every agent on that host. This page moves the processes to a per-host broker, so that a restarted session host attaches to processes that kept running. A process is started again only when it really ended. Then it resumes from its last checkpoint, by the same rules as a move or a sleep.

## Who owns a provider process

- **The session broker.** Each worker runs one session broker per OS user. It is a small, separate program, `lervo-session-broker`, with no provider logic, no decoding, and no network access.
- **Its service.** It runs as a user service that outlives the ADE, the session host, and the resident core: a LaunchAgent on macOS with `KeepAlive` and `AbandonProcessGroup`, and a `systemd --user` unit on Linux. On WSL without systemd, the resident core starts it detached with `setsid`. There it survives session host and resident restarts, not a shutdown of the WSL virtual machine.
- **Spawning.** The broker starts each provider process as its child, in a new session and process group, with the program, arguments, environment, and working directory the provider adapter prepared. It holds the process's stdin, stdout, and stderr pipes, or the master side of its terminal for a CLI session.
- **Draining.** The broker always reads the process's output, whether or not a client is attached, so a provider never blocks on a full pipe. Stderr goes to an owner-only, size-bounded log.
- **Clients.** The session host is a client of the broker's socket. So is any later tool that needs to observe a session. The session host no longer starts or kills a provider process itself.
- **The socket.** The broker listens on a Unix socket in an owner-only directory (mode 0700). It accepts a client only when the peer's user ID matches (`LOCAL_PEERCRED` on macOS, `SO_PEERCRED` on Linux) and the client presents the token in the broker's owner-only token file.

## Attaching and replay

- **Frames.** The broker numbers each output frame with `incarnationId` and `seq`, from 0 for each process incarnation, and records each turn's `turnStartSeq` when it writes the turn's input.
- **Where a new session host starts.** The session host keeps a cursor, `incarnationId` and `deliveredSeq`, written at every turn end and at most once per second between. After a restart it asks for `min(deliveredSeq + 1, turnStartSeq)`, so the decoder reads the current turn from its beginning.
- **Duplicates.** The core decoder drops them, not the session host. It stores each session's `(incarnationId, lastRecordedSeq)` with the message records in the same transaction and skips frames at or below it, so a frame received twice is recorded once, even across a core restart.
- **One writer.** A session has one writer at a time. A new writer attachment from a session host closes the previous writer's connection, so two session hosts never both write to one process. Observers may attach read-only.
- **Disconnects.** The broker notices a closed client at once, even while the process is quiet, and keeps serving every other connection.

[Session replay](session-replay.md) defines the frame fields, the attach request and answer, the cursor, the gap rule, and the idempotent store.

### The output buffer

- The broker keeps the last 8 MiB of each session's frames, and at most 256 MiB across sessions. The oldest frames go first.
- When a turn's output is longer than the buffer, its `turnStartSeq` is evicted, and attaching to that turn is a gap. The session host rebuilds the turn's items from the provider's session record and continues at the oldest buffered frame. The process is not stopped for a gap.

### Input arrives once

- Every input frame carries an `inputId`: the core record ID of the owner's message, the room delivery, or the card answer that it carries.
- The broker writes an input to the process at most once per incarnation. It answers a repeated `inputId` with `duplicate` and writes nothing. It remembers the last 4,096 input IDs of each incarnation.
- A session host that loses its connection while sending resends with the same `inputId` after it attaches again. That makes the send safe to repeat.
- After a process ended, the input that started the cut-off turn may already be in the provider's session record. Before resuming, the adapter checks the record for that input. When the input is there, the resumed session receives a short continuation note instead of the input itself.

## When the process really ended

- **What the broker reports.** The broker reaps the process and records its exit code or signal. It keeps the last frames for the next attachment for 24 hours.
- **Same worker.** A process that ended on its own worker resumes there, in place. The worktree is current, so nothing is restored from a checkpoint. Lervo starts a new incarnation with the provider's resume option, and the turn that was running is marked cut off and continues.
- **Another worker.** A move or a drop restores the checkpoint first, as [checkpoints and continuity](checkpoints-and-continuity.md) defines.
- **One process per session.** Before resuming, Lervo confirms through the broker, or through the process table as the session host does today, that no process still holds the provider session.

## The broker's own upgrade

The broker changes rarely: it has no provider logic, and its protocol is versioned. A new broker first tries a handover. The old broker passes every process's pipe or terminal descriptors, buffers, and input-ID sets to the new one over a Unix socket with `SCM_RIGHTS`, then exits. The processes keep running, because their descriptors stay open. When the handover fails, the broker restarts, and each session resumes in place from its last checkpoint, which cuts off its running turn.

## Provider support

| Provider and mode                                      | Survives a session host restart under the broker                                                              | Resumes by ID after the process ended                                                                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code, `--print` with `stream-json` in and out   | Confirmed on 2026-11-30 with Claude Code 2.1.330 (see below)                                                  | Confirmed: `--resume <session-id>` kept the context and the session ID                                                                                             |
| Claude Code, CLI (terminal)                            | Inferred: the broker holds the terminal master, as `tmux` and `dtach` do                                      | Inferred from `claude --resume <session-id>` in the CLI's help; not run                                                                                            |
| Codex, `codex exec --json`                             | Not run under the broker; inferred, because it reads and writes only its pipes                                | Confirmed on 2026-11-30 with codex-cli 0.172.0: `thread.started` names the thread ID, and `codex exec resume <id>` kept the context and the ID                     |
| Codex, CLI (terminal), which hosted sessions use today | Inferred, as for the Claude Code CLI                                                                          | Inferred from `codex resume [SESSION_ID]` in the CLI's help. The ID comes from the rollout file name; the adapter declares `resume: false` until it records the ID |
| Codex, `app-server`                                    | Not needed: `codex app-server daemon` and `proxy` already keep a server across clients. Experimental; not run | Not run                                                                                                                                                            |

The Claude Code check ran outside any repository with a minimal broker. That broker owned the process's pipes and replayed numbered lines from a Unix socket. Client A sent "Reply with exactly one word: ALPHA" and died before the answer. Client B attached from frame 0 and received the whole turn, ending in `ALPHA`. When the broker was killed, the process ended at the end of its stdin. `claude -p --resume <id>` then answered the question about the earlier word with `ALPHA`, under the same session ID. The minimal broker also showed a defect the real one must avoid: it served one connection at a time and missed a client that closed while the process was quiet.

## What the owner sees

| Failure                                             | In the conversation                                                                                                                  | Attention                                                                                                                                                                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The session host restarts and attaches again        | Nothing                                                                                                                              | None                                                                                                                                                                                                                                |
| Attaching fails, and the process is confirmed ended | One quiet line per running agent: "Lervo reconnected Kian from its last checkpoint · what Kian did after it runs again"              | None                                                                                                                                                                                                                                |
| The broker died                                     | The same line for each agent that was in a turn                                                                                      | `session_broker_restarted`, Lervo debt with no owner action. Three restarts in 10 minutes make it `session_broker_unstable`. The worker then fails placement criterion 1 until the broker runs for 10 minutes, and its agents move. |
| Resuming fails                                      | One line in the attention color: "Kian could not continue its previous session · Lervo started a new session with this conversation" | `session_resume_failed`, Lervo debt. When the cause is a missing provider login, it is a credentials notice instead, and the agent waits with `no_worker_ready`.                                                                    |

## Events

Privacy for every event below: IDs, counts, sequence numbers, enumerated values, and times only. No output, input, path, socket name, or token enters an event. The broker's buffer lives in memory only, and its stderr log is owner-only and bounded. These events take the same schema version as the other host events.

### `host.broker.started`

- **Required fields:** `hostId`, `brokerInstanceId`, `brokerVersion`, `cause` (`boot`, `crash_restart`, `upgrade_handover`, `upgrade_restart`), `carriedSessionCount`, `occurredAt`.
- **Failure meaning:** none. After `crash_restart` or `upgrade_restart`, every session of the previous broker ended and resumes in place.

### `session.process.attached`

- **Required fields:** `sessionId`, `agentId`, `hostId`, `brokerInstanceId`, `incarnationId`, `nextSeq`, `replayedFrameCount`, `gapFrameCount` (0 without a gap), `occurredAt`.
- **Failure meaning:** none. A non-zero `gapFrameCount` means the missing items come from the provider's session record.

### `session.process.attach_failed`

- **Required fields:** `sessionId`, `hostId`, `failureCode` (`broker_unreachable`, `protocol_mismatch`, `incarnation_unknown`, `unauthorized`, `attach_timeout`), `attemptCount`, `occurredAt`.
- **Failure meaning:** the session host tried three times over 10 seconds. Lervo then asks the broker, or reads the process table, whether the process still runs. A live process is stopped through the broker before the session resumes, so one session never has two processes.

### `session.process.exited`

- **Required fields:** `sessionId`, `incarnationId`, `exitCode` or `signal`, `inTurn`, `cause` (`provider_exit`, `broker_lost`, `stopped_by_lervo`), `occurredAt`.
- **Failure meaning:** none. With `inTurn: true`, the turn is cut off.

### `session.process.resumed`

- **Required fields:** `sessionId`, `agentId`, `hostId`, `fromIncarnationId`, `toIncarnationId`, `resumeMode` (`native_session`, `fresh_session`), `cutOffTurnId` (null between turns), `inputAlreadyInRecord`, `occurredAt`.
- **Failure meaning:** none.

### `session.process.resume_failed`

- **Required fields:** `sessionId`, `agentId`, `failureCode` (`session_record_missing`, `provider_refused`, `provider_login_missing`, `start_failed`), `fallback` (`fresh_session`, `waiting`), `occurredAt`.
- **Failure meaning:** with `fresh_session`, the agent continues in a new provider session and loses that provider's own context of the earlier session. With `waiting`, the agent does not work until a start succeeds.
