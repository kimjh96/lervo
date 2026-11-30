# Host states and events

Status: `proposed`
As of: 2026-11-30

These are the states and events of [the hosts contract](../hosts.md) for [ADR-0688](../../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md).

**Privacy for every state and event:** they carry IDs, hashes, counts, enumerated reasons, and times. Owner-given names, addresses, tailnet or public IPs, branch names, paths, file contents, commit messages, and session record contents never enter one. Names and addresses stay in the Hub's owner-only host registry. Checkpoint content stays in the Hub's encrypted content-addressed store.

**Schema:** every event below is a new type at the next event schema version after ADR-0687's events. Readers ship before writers select that version (ADR-0332). Until a writer selects that version, the features that need these events stay off, so no transition commits without its event.

## States

| State             | Values                                                                                 | Kept by                              |
| ----------------- | -------------------------------------------------------------------------------------- | ------------------------------------ |
| Worker connection | `connected`, `unreachable`, `dropped`, `asleep`, `offline`, `disabled`                 | The Hub, from heartbeats and notices |
| Worker readiness  | Per project and requirement: `ready`, `missing`, `unchecked`                           | The Hub, from the worker's checks    |
| Worker load       | `light`, `moderate`, `high`                                                            | The Hub, from heartbeats             |
| Hub reachability  | `reachable`, `unreachable`, with `lastSeenAt`                                          | Each host, for itself                |
| Agent placement   | `placed`, `moving`, `waiting`, `resuming`, with `workerId`, `epoch`, and `pinned`      | The Hub                              |
| Turn continuity   | `running`, `checkpointed`, `cut_off`, `resumed`, `superseded`                          | The Hub                              |
| Device            | `pairing`, `paired`, `revoked`                                                         | The Hub                              |
| Network path      | `tailscale`, `direct`, `relay`, `none`                                                 | Each host, for its own connection    |
| Hub move          | `previewed`, `in_progress` with `step`, `completed`, `failed` with `step`, `cancelled` | The old Hub, then the new Hub        |

`offline` is a worker the owner shut down or detached on purpose. `dropped` is one that stopped sending heartbeats without notice. `disabled` is a worker the owner turned off.

## Workers

### `host.worker.attached`

- **Required fields:** `hostId`, `environment`, `keyFingerprint`, `pairingId`, `occurredAt`.
- **Failure meaning:** none. A worker without this event is not attached, and no agent is placed on it.

### `host.worker.state.changed`

- **Required fields:** `hostId`, `from`, `to`, `cause` (`heartbeat_missed`, `heartbeat_resumed`, `sleep_notice`, `woke`, `owner_disabled`, `owner_enabled`, `detached`), `lastHeartbeatAt`, `occurredAt`.
- **Failure meaning:** none. The Hub derives the state again from the next heartbeat or its absence.

### `host.worker.readiness.changed`

- **Required fields:** `hostId`, `projectId`, `requirement` (`checkout`, `provider_login`, `git_push`, or `tool:<name>`), `provider` when the requirement is `provider_login`, `from`, `to`, `occurredAt`.
- **Failure meaning:** a check that cannot run records `unchecked`, never `ready`. A `missing` requirement is a credentials notice that blocks only placement on that worker.

## Placement

### `placement.decided`

- **Required fields:** `agentId`, `fromHostId` (null at first placement), `toHostId`, `epoch`, `reason` (`initial`, `current_not_ready`, `role_requirement`, `load`, `cost`, `worker_asleep`, `worker_dropped`, `worker_disabled`, `pinned`, `unpinned`), `pinned`, `occurredAt`.
- **Failure meaning:** none. A decision is a record of intent; `placement.move.completed` or `placement.move.failed` follows for each session that moves.

### `placement.move.completed`

- **Required fields:** `agentId`, `sessionId`, `fromHostId`, `toHostId`, `epoch`, `checkpointId`, `durationMs`, `occurredAt`.
- **Failure meaning:** none.

### `placement.move.failed`

- **Required fields:** `agentId`, `sessionId`, `fromHostId`, `toHostId`, `epoch`, `stage` (`transfer`, `checkout`, `session_import`, `start`), `failureCode` (`checkpoint_transfer_failed`, `checkout_update_failed`, `session_import_failed`, `target_not_ready`, `move_timeout`), `occurredAt`.
- **Failure meaning:** the agent stays on `fromHostId` with its epoch unchanged and continues from its checkpoint there. Nothing on the target is used. Lervo does not try the same agent and target for 30 minutes. The conversation gets one quiet line, and the Hosts sheet shows the fix on the target's row.

### `placement.waiting`

- **Required fields:** `agentId`, `reason` (`no_worker`, `no_worker_ready`, `pinned_worker_offline`), `missingRequirements` (the requirement names no worker meets), `candidateCount`, `occurredAt`.
- **Failure meaning:** the agent does not work until a later `placement.decided`. Other agents are unaffected. `pinned_worker_offline` needs no owner action; the other reasons set the conversation's needs-you dot.

### `placement.pin.changed`

- **Required fields:** `agentId`, `pinned`, `hostId`, `occurredAt`.
- **Failure meaning:** none. Only the owner changes a pin.

## Checkpoints and turns

### `checkpoint.recorded`

- **Required fields:** `checkpointId`, `agentId`, `sessionId`, `turnId`, `hostId`, `epoch`, `kind` (`turn_end`, `sleep_cutoff`), `headCommit`, `worktreeDigest`, `sessionRecordDigest` (null when the adapter's `sessionTransfer` is `none`), `uncommittedPathCount`, `bytes`, `uploaded`, `occurredAt`.
- **Failure meaning:** none. `uploaded: false` means the checkpoint is on the worker only; the agent cannot move until a later event or `checkpoint.uploaded` says it reached the Hub.

### `checkpoint.uploaded`

- **Required fields:** `checkpointId`, `agentId`, `epoch`, `accepted`, `occurredAt`.
- **Failure meaning:** `accepted: false` means the epoch was stale; the checkpoint is kept as superseded and never applied.

### `checkpoint.failed`

- **Required fields:** `agentId`, `sessionId`, `turnId`, `hostId`, `failureCode` (`git_failed`, `session_export_failed`, `checkpoint_too_large`, `checkpoint_timeout`), `retryable`, `occurredAt`.
- **Failure meaning:** the previous checkpoint stays the latest. The agent keeps working on its worker but cannot move until a checkpoint records. A retryable failure retries at the next turn end.

### `placement.turn.cut_off`

- **Required fields:** `agentId`, `sessionId`, `turnId`, `hostId`, `cause` (`worker_dropped`, `sleep`), `lastCheckpointId`, `lastCheckpointAt`, `occurredAt`.
- **Failure meaning:** the turn's work after `lastCheckpointAt` is not on the Hub. It runs again when the turn resumes.

### `placement.turn.resumed`

- **Required fields:** `agentId`, `sessionId`, `turnId`, `fromCheckpointId`, `toHostId`, `epoch`, `resumeMode` (`native_session`, `fresh_session`), `occurredAt`.
- **Failure meaning:** none. A resume that fails records `placement.move.failed` with stage `start`, and placement evaluates again.

### `placement.turn.superseded`

- **Required fields:** `agentId`, `sessionId`, `turnId`, `hostId`, `staleEpoch`, `currentEpoch`, `supersededCheckpointId`, `externalEffects` (each of `pushed`, `pull_request`, `message` that the turn made), `occurredAt`.
- **Failure meaning:** none. The result is kept for 14 days and never applied. A non-empty `externalEffects` puts one quiet line in the conversation.

## Devices and paths

### `device.pairing.started`

- **Required fields:** `pairingId`, `kind` (`device`, `worker`), `expiresAt`, `occurredAt`.
- **Failure meaning:** none. The secret is never in the event.

### `device.paired`

- **Required fields:** `pairingId`, `hostId`, `kind` (`desktop`, `phone`, `worker`), `environment`, `keyFingerprint`, `occurredAt`.
- **Failure meaning:** none.

### `device.pairing.failed`

- **Required fields:** `pairingId`, `failureCode` (`pairing_expired`, `pairing_reused`, `hub_key_mismatch`, `key_unavailable`), `occurredAt`.
- **Failure meaning:** nothing was recorded for the device. `pairing_reused` is also attention without an owner action.

### `device.revoked`

- **Required fields:** `hostId`, `keyFingerprint`, `occurredAt`.
- **Failure meaning:** none. The key stops working when this event commits; a revocation that fails to commit leaves the key working and is retried.

### `host.path.changed`

- **Required fields:** `hostId`, `from`, `to` (`tailscale`, `direct`, `relay`, `none`), `cause` (`reconnect`, `better_path`, `path_lost`, `relay_unavailable`), `occurredAt`.
- **Failure meaning:** `to: none` means the host cannot reach the Hub, and the unreachable-Hub behavior applies.

## The Hub

### `hub.reachability.changed`

- **Required fields:** `observerHostId`, `to` (`reachable`, `unreachable`), `lastSeenAt`, `heldWriteCount`, `heldMessageCount`, `occurredAt`.
- **Failure meaning:** none. The host writes it to its own event chain and replicates it after reconnect.

### `hub.move.started`, `hub.move.step.completed`, `hub.move.completed`, `hub.move.failed`, `hub.move.cancelled`

- **Required fields:** `moveId`, `fromHostId`, `toHostId`, `occurredAt`. A step event adds `step` (1 to 5). `hub.move.completed` adds `manifestDigest` and `handoverRecordDigest`. `hub.move.failed` adds `step` and `failureCode` (`turn_wait_timeout`, `copy_failed`, `digest_mismatch`, `handover_failed`).
- **Failure meaning:** a failure before step 4 changes nothing, and the old Hub stays the Hub. After step 4 the move cannot fail back; a host that missed step 5 reconnects with the handover record later.
