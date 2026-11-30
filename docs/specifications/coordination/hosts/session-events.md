# Session events

Status: `proposed`
As of: 2026-11-30

These are the events of [session processes](session-processes.md) for [ADR-0688](../../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md).

**Privacy for every event:** IDs, counts, sequence numbers, enumerated values, and times only. No output, input, path, socket name, or token enters an event. A shim keeps its buffer in memory only. Its input journal holds input IDs, never input text. Its stderr log is owner-only and bounded. These events take the same schema version as the other host events.

## `host.broker.started`

- **Required fields:** `hostId`, `brokerInstanceId`, `brokerVersion`, `cause` (`boot`, `crash_restart`, `upgrade`), `reattachedShimCount`, `missingShimCount`, `occurredAt`.
- **Failure meaning:** none. A missing shim's session already ended and resumes in place; its own `session.process.exited` says why.

## `session.process.attached`

- **Required fields:** `sessionId`, `agentId`, `hostId`, `incarnationId`, `incarnationOrdinal`, `writerGeneration` (null for an observer), `fromSeq`, `replayedFrameCount`, `gapFrameCount` (0 without a gap), `occurredAt`.
- **Failure meaning:** none. A non-zero `gapFrameCount` means the missing items come from the provider's session record.

## `session.process.attach_failed`

- **Required fields:** `sessionId`, `hostId`, `failureCode` (`shim_unreachable`, `protocol_mismatch`, `incarnation_unknown`, `unauthorized`, `writer_superseded`, `attach_timeout`), `attemptCount`, `occurredAt`.
- **Failure meaning:** with `writer_superseded`, a newer session host is the writer, and this one stops writing. With any other code, the session host tried three times over 10 seconds. Lervo then checks whether the session's process tree still runs. A live tree is ended through its shim before the session resumes, so one session never has two process trees.

## `session.process.exited`

- **Required fields:** `sessionId`, `incarnationId`, `exitCode` or `signal`, `inTurn`, `cause` (`provider_exit`, `shim_lost`, `stopped_by_lervo`), `treeEnded`, `occurredAt`.
- **Failure meaning:** none. With `inTurn: true`, the turn is cut off. `treeEnded: false` means a process of the tree outlived SIGKILL's grace, and the session does not resume until it is gone.

## `session.process.resumed`

- **Required fields:**
  - `sessionId`, `agentId`, and `hostId`.
  - `fromIncarnationId` and `toIncarnationId`.
  - `resumeMode` (`native_session` or `fresh_session`).
  - `cutOffTurnId` (null between turns).
  - The input check's counts: `inputsReceived`, `inputsUncertain`, and `inputsResent`.
  - `occurredAt`.
- **Failure meaning:** none. A non-zero `inputsUncertain` means the continuation note quoted those inputs.

## `session.process.resume_failed`

- **Required fields:** `sessionId`, `agentId`, `failureCode` (`session_record_missing`, `provider_refused`, `provider_login_missing`, `provider_model_refused`, `start_failed`), `fallback` (`fresh_session`, `waiting`), `occurredAt`.
- **Failure meaning:** with `fresh_session`, the agent continues in a new provider session and loses that provider's own context of the earlier session. With `waiting`, the agent does not work until a start succeeds.
