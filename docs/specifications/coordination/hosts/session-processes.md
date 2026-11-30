# Session processes that outlive the session host

Status: `proposed`
As of: 2026-11-30

This page belongs to [the hosts contract](../hosts.md) for [ADR-0688](../../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md). Today the session host starts each provider process as its own child, holds its pipes or its terminal, and kills it when the session host ends. Restarting or upgrading the session host therefore ends every agent on that host. This page moves each process under its own small shim, so a restarted session host attaches to processes that kept running. A process starts again only when it really ended, and then it resumes from its last checkpoint, by the same rules as a move or a sleep.

- [Session replay](session-replay.md): where a new session host starts reading, and how a repeated frame stays one record.
- [Session events](session-events.md): the events of this page, with their fields, privacy, and failure meaning.

## Who owns a provider process

### The shim

- **One per session.** Each session runs under its own `lervo-session-shim`, a small program with no provider logic, no decoding, and no network access, in the manner of `containerd-shim` and `conmon`.
- **The parent.** The shim starts the provider process as its child, with the program, arguments, environment, and working directory the provider adapter prepared. Because it is the parent, it reaps the process and records its exit code or signal.
- **The stream.** The shim holds the process's stdin, stdout, and stderr pipes, or the master side of its terminal for a CLI session. It always reads the output, whether or not a client is attached, so a provider never blocks on a full pipe. Stderr goes to an owner-only, size-bounded log.
- **Its own state.** The shim keeps the session's numbered frames and its 8 MiB buffer, `turnStartSeq`, and the input journal ([inputs](#inputs)).
- **Its own socket.** The shim listens on its own Unix socket in an owner-only directory (mode 0700). It accepts a client only when the peer's user ID matches (`LOCAL_PEERCRED` on macOS, `SO_PEERCRED` on Linux) and the client presents the token in the shim's owner-only token file.

### The broker

- **One per worker and user.** `lervo-session-broker` starts shims and keeps their registry: for each session, the shim's PID, its start time, its socket, and its version, in an owner-only file. It holds no pipe and no buffer.
- **Its service.** It runs as a user service: a LaunchAgent with `KeepAlive` and `AbandonProcessGroup` on macOS, and a `systemd --user` unit with `KillMode=process` on Linux.
- **What a restart changes.** When the broker restarts or is upgraded, the new broker reads the registry and checks each shim by PID, start time, and a socket handshake. It drops entries whose shim is gone. No session stops.
- **The client's path.** The session host asks the broker where a session's shim is, then talks to the shim directly.

### Leaving the service's control group

A shim must outlive the broker's service, so it never stays in the broker's process group or control group.

- **Linux with systemd.** The broker starts each shim with `systemd-run --user --scope --unit lervo-session-<sessionId>`. Each session gets its own scope, which `KillMode=process` on the broker's unit leaves alone. A headless Linux worker also needs `user_linger` ([readiness](../hosts.md#readiness)); without it, logging out stops the user manager and every scope.
- **macOS.** The broker starts each shim in a new session with `setsid`. With `AbandonProcessGroup`, launchd does not kill it when the broker's job ends. Whether launchd leaves such a process alone on every job stop is checked in roadmap increment H12.
- **WSL without systemd.** The resident core starts the broker detached with `setsid`, and the broker starts each shim the same way. Shims survive session host, resident, and broker restarts, but not a shutdown of the WSL virtual machine.

### The session's process tree

The provider process, and every process it starts, such as a test run or `git push`, belong to the session: its systemd scope on Linux, or its process group on macOS and on Linux without systemd. When the provider process ends, the shim ends the rest of the tree with SIGTERM, then SIGKILL after 5 seconds. It reports the process ended only after that. A leftover tool process therefore cannot repeat an external effect alongside the resumed turn. On macOS, a tool process that leaves its process group on purpose, as a daemon does, escapes this.

### Memory

A shim holds at most its 8 MiB buffer and its journal, and the broker holds no buffer. An out-of-memory kill of a shim ends only its own session, which resumes in place. Lervo does not lower any process's OOM score, which a user service is not allowed to do.

## Attaching

- **Writers.** A session has one writer at a time. A writer attaches with the `writerGeneration` the core issued for the session, which increases each time the core hands the session to a session host. The shim refuses a generation lower than the highest it has seen with `writer_superseded`. A writer with a higher generation closes the previous writer's connection. Two session hosts therefore never take turns as the writer.
- **Observers.** Observers attach read-only.
- **Disconnects.** The shim notices a closed client at once, even while the process is quiet.
- **Replay.** [Session replay](session-replay.md) defines the frames, where a new session host starts, gaps, and how the core decoder drops repeated frames.

## Inputs

- **One write each.** Every input carries `startsTurn` ([session replay](session-replay.md#the-turns-start)) and an `inputId`: the core record ID of the owner's message, the room delivery, or the card answer it carries. The shim writes an input at most once per incarnation, answers a repeated `inputId` with `duplicate`, and acknowledges each written input to the writer.
- **The journal.** Before it writes an input, the shim appends the `inputId` to the input journal, an owner-only file beside its socket. The journal therefore lists every input the incarnation may have received.
- **The marker.** Each adapter declares `inputMarker`:
  - `echo`: the provider echoes each input with an ID that Lervo gave it, which the decoder records. For Claude Code, `--replay-user-messages` is already on; whether a Lervo-given ID survives in the echo is checked in H12.
  - `text`: the adapter appends a one-line marker that carries the `inputId` to each input, and the provider keeps it in its record.
  - `none`.

### After a process ended

Before a session resumes, Lervo checks every input in the ended incarnation's journal against the provider's session record, not only the input that started the cut-off turn. That includes messages, room deliveries, and card answers written during the turn.

- An input whose echo the decoder recorded, or whose marker is in the record, was received. It is not sent again.
- An input that is in the journal but cannot be shown to be received is uncertain. The resumed session receives a continuation note that quotes it and says it may already have been received.
- An input that the shim never acknowledged and that is not in the journal was not written. It is sent again.

A new shim has no memory of the previous incarnation's inputs. When a session host gets `incarnation_unknown`, it does not resend its pending inputs directly. They go through this check.

## When the process really ended

- **What the shim reports.** The shim keeps the last frames, the exit status, and the journal for the next attachment for 24 hours, then exits.
- **Same worker.** A process that ended on its own worker resumes there, in place. The worktree is current, so nothing is restored from a checkpoint. Lervo starts a new shim, which starts a new incarnation with the provider's resume option. The turn that was running is marked cut off and continues.
- **Another worker.** A move or a drop restores the checkpoint first, as [checkpoints and continuity](checkpoints-and-continuity.md) defines.
- **One process tree per session.** Before resuming, Lervo confirms through the broker and the process table that no process of the session's tree still runs.

## Upgrades

- **The session host, the resident core, and the ADE.** They restart freely. No session stops.
- **The broker.** It restarts, and the new broker reattaches to the shims in its registry. No session stops.
- **A shim.** A running shim keeps its version until its incarnation ends. New sessions and resumed incarnations use the new shim. Each broker and session host speaks the current shim protocol and the one before it. A shim that must be replaced sooner, such as for a security fix, is ended at its session's next turn end, and the session resumes in place.

## Provider support

| Provider and mode                                      | Keeps running when the client goes away                                                           | Resumes by ID after the process ended                                                                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code, `--print` with `stream-json` in and out   | Confirmed on 2026-11-30 with Claude Code 2.1.330, under a minimal holder                          | Confirmed: `--resume <session-id>` kept the context and the session ID                                                                                             |
| Claude Code, CLI (terminal)                            | Inferred: the shim holds the terminal master, as `tmux` and `dtach` do                            | Inferred from `claude --resume <session-id>` in the CLI's help; not run                                                                                            |
| Codex, `codex exec --json`                             | Not run under a holder; inferred, because it reads and writes only its pipes                      | Confirmed on 2026-11-30 with codex-cli 0.172.0 and `-m gpt-6-luna`: `thread.started` names the thread ID, and `codex exec resume <id>` kept the context and the ID |
| Codex, CLI (terminal), which hosted sessions use today | Inferred, as for the Claude Code CLI                                                              | Inferred from `codex resume [SESSION_ID]` in the CLI's help. The ID comes from the rollout file name; the adapter declares `resume: false` until it records the ID |
| Codex, `app-server`                                    | Not run; a possible alternative, through `codex app-server daemon` and `proxy`, both experimental | Not run                                                                                                                                                            |

The Codex check needed `-m gpt-6-luna`, because the login refused the configured default model, `gpt-6.1-sol`. The `provider_model` readiness requirement covers that gap.

The Claude Code check ran outside any repository with a minimal holder. The holder owned the process's pipes and replayed numbered lines from a Unix socket. Client A sent "Reply with exactly one word: ALPHA" and died before the answer. Client B attached from frame 0 and received the whole turn, ending in `ALPHA`. When the holder was killed, the process ended at the end of its stdin. `claude -p --resume <id>` then answered the question about the earlier word with `ALPHA`, under the same session ID. The holder served one connection at a time and missed a client that closed while the process was quiet, which the shim must not do.

This confirms only that a holder can replay from frame 0. Reattaching a real session host, and rebuilding a gap from the session record, are checked in H12.

## What the owner sees

The two conversation lines below are not in mockup v7 yet; Mira draws them in the next version.

| Failure                                         | In the conversation                                                                                                                          | Attention                                                                                                                                                                                      |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The session host, resident, or broker restarts  | Nothing                                                                                                                                      | None. Three broker restarts in 10 minutes raise `session_broker_unstable`, Lervo debt with no owner action; running sessions continue, and the worker takes no new session until it is stable. |
| A shim or its process ended                     | One quiet line per agent that was in a turn: "Lervo reconnected Kian from the checkpoint saved at 14:02 · what Kian did after it runs again" | `session_shim_lost` when the shim itself died, Lervo debt with no owner action                                                                                                                 |
| Attaching fails, and the session's tree is gone | The same line                                                                                                                                | None                                                                                                                                                                                           |
| Resuming fails                                  | One line in the attention color: "Kian could not continue its previous session · Lervo started a new session and gave it this conversation"  | `session_resume_failed`, Lervo debt. When the cause is a missing provider login or a refused model, it is a credentials notice instead, and the agent waits with `no_worker_ready`.            |
