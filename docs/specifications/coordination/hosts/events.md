# Host states and events

Status: `proposed`
As of: 2026-11-30

These are the states and events of [the hosts contract](../hosts.md) for [ADR-0688](../../../decisions/coordination/hosts/0688-run-one-hub-per-organization-and-place-each-agent-on-a-worker.md).

**Privacy for every state and event:** they carry IDs, hashes, counts, enumerated reasons, and times. Owner-given names, addresses, tailnet or public IPs, branch names, paths, file contents, commit messages, and session record contents never enter one. Names and addresses stay in the Hub's owner-only host registry. Checkpoint content stays in the Hub's encrypted content-addressed store.

**Schema:** every event below is a new type at the next event schema version after ADR-0687's events. Readers ship before writers select that version (ADR-0332). Until a writer selects that version, the features that need these events stay off, so no transition commits without its event.

## States

| State             | Values                                                                                 | Kept by                                          |
| ----------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Worker connection | `connected`, `unreachable`, `dropped`, `asleep`, `offline`, `disabled`                 | The Hub, from heartbeats and notices             |
| Worker readiness  | Per project and requirement: `ready`, `missing`, `unchecked`                           | The Hub, from the worker's checks                |
| Worker load       | `light`, `moderate`, `high`                                                            | The Hub, from heartbeats                         |
| Hub reachability  | `reachable`, `unreachable`, with `lastSeenAt`                                          | Each host, for itself                            |
| Agent placement   | `placed`, `moving`, `waiting`, `resuming`, with `workerId` and `placementRevision`     |
| Placement mode    | `automatic`, `pinned`, `pinned_waiting`, `returning_to_automatic`, with `pinnedHostId` | The Hub                                          |
| Session epoch     | An integer per `agentId` and `sessionId`                                               | The Hub                                          |
| Worker lease      | `valid`, `expired`, with the last grant's time                                         | Each worker, for itself; the Hub, for its grants |
| Turn continuity   | `running`, `checkpointed`, `cut_off`, `resumed`, `superseded`                          | The Hub                                          |
| Device            | `pairing`, `paired`, `revoked`                                                         | The Hub                                          |
| Network path      | `tailscale`, `direct`, `relay`, `none`                                                 | Each host, for its own connection                |
| Hub move          | `previewed`, `in_progress` with `step`, `completed`, `failed` with `step`, `cancelled` | The old Hub, then the new Hub                    |

`offline` is a worker the owner shut down or detached on purpose. `dropped` is one that stopped sending heartbeats without notice. `disabled` is a worker the owner turned off.

## Workers

### `host.worker.attached`

- **Required fields:** `hostId`, `environment`, `keyFingerprint`, `pairingId`, `occurredAt`.
- **Failure meaning:** none. A worker without this event is not attached, and no agent is placed on it.

### `host.worker.state.changed`

- **Required fields:** `hostId`, `from`, `to`, `cause` (`heartbeat_missed`, `heartbeat_resumed`, `sleep_notice`, `dark_wake`, `woke`, `lease_expired`, `owner_disabled`, `owner_enabled`, `detached`), `lastHeartbeatAt`, `occurredAt`.
- **Failure meaning:** none. The Hub derives the state again from the next heartbeat or its absence.

### `host.worker.readiness.changed`

- **Required fields:** `hostId`, `projectId`, `requirement` (`checkout`, `provider_login`, `git_push`, or `tool:<name>`), `provider` when the requirement is `provider_login`, `from`, `to`, `occurredAt`.
- **Failure meaning:** a check that cannot run records `unchecked`, never `ready`. A `missing` requirement is a credentials notice that blocks only placement on that worker.

## Placement

### `placement.decided`

- **Required fields:** `agentId`, `fromHostId` (null at first placement), `toHostId`, `placementRevision`, `reason` (`initial`, `current_not_ready`, `role_requirement`, `load`, `cost`, `worker_asleep`, `worker_dropped`, `worker_disabled`, `pinned`, `returned_to_automatic`), `mode`, `reasonFacts`, `occurredAt`.
- **Failure meaning:** none. No session's epoch changes here. A decision is a record of intent; `placement.move.completed` or `placement.move.failed` follows for each session that moves.

### `placement.move.completed`

- **Required fields:** `agentId`, `sessionId`, `fromHostId`, `toHostId`, `sessionEpoch` (the new value), `checkpointId`, `durationMs`, `occurredAt`.
- **Failure meaning:** none.

### `placement.move.failed`

- **Required fields:** `agentId`, `sessionId`, `fromHostId`, `toHostId`, `sessionEpoch` (unchanged), `stage` (`transfer`, `checkout`, `session_import`, `start`), `failureCode` (`checkpoint_transfer_failed`, `checkout_update_failed`, `session_import_failed`, `target_not_ready`, `move_timeout`), `occurredAt`.
- **Failure meaning:** the session stays on `fromHostId` with its epoch unchanged and continues from its checkpoint there. Nothing on the target is used. Lervo does not try the same agent and target for 30 minutes. The conversation gets one quiet line, and the Hosts sheet shows the fix on the target's row.

### `placement.waiting`

- **Required fields:** `agentId`, `sessionId` when the wait is for one session, `reason` (`no_worker`, `no_worker_ready`, `pinned_worker_offline`, `checkpoint_on_unreachable_worker`), `missingRequirements` (the requirement names no worker meets), `candidateCount`, `occurredAt`.
- **Failure meaning:** the agent does not work until a later `placement.decided`. Other agents are unaffected. `pinned_worker_offline` needs no owner action. `checkpoint_on_unreachable_worker` lasts at most 30 minutes, then the session continues from the earlier checkpoint on the Hub. `no_worker` and `no_worker_ready` set the conversation's needs-you dot.

### `placement.mode.changed`

- **Required fields:** `agentId`, `from`, `to` (each a placement mode), `pinnedHostId` (null when `to` is `automatic`), `cause` (`owner_kept`, `owner_returned_to_automatic`, `pinned_host_unavailable`, `pinned_host_available`, `placement_decided`), `placementRevision`, `occurredAt`.
- **Privacy:** IDs and enumerated values only. The reason line the detail shows is built in the interface from the placement record and the registry's names.
- **Failure meaning:** none for the record. Only the owner causes `owner_kept` and `owner_returned_to_automatic`. A request the Hub has not received has changed nothing; the device keeps it and sends it after reconnect.

## Checkpoints and turns

### `checkpoint.recorded`

- **Required fields:** `checkpointId`, `agentId`, `sessionId`, `turnId`, `hostId`, `sessionEpoch`, `kind` (`turn_end`, `sleep_cutoff`), `headCommit`, `worktreeDigest`, `sessionRecordDigest` (null when the adapter's `sessionTransfer` is `none`), `uncommittedPathCount`, `bytes`, `uploaded`, `occurredAt`.
- **Failure meaning:** none. `uploaded: false` means the checkpoint is on the worker only; the agent cannot move until a later event or `checkpoint.uploaded` says it reached the Hub.

### `checkpoint.uploaded`

- **Required fields:** `checkpointId`, `agentId`, `sessionId`, `sessionEpoch`, `accepted`, `occurredAt`.
- **Failure meaning:** `accepted: false` means the epoch was stale; the checkpoint is kept as superseded and never applied.

### `checkpoint.failed`

- **Required fields:** `agentId`, `sessionId`, `turnId`, `hostId`, `failureCode` (`git_failed`, `session_export_failed`, `checkpoint_too_large`, `checkpoint_timeout`), `retryable`, `occurredAt`.
- **Failure meaning:** the previous checkpoint stays the latest. The agent keeps working on its worker but cannot move until a checkpoint records. A retryable failure retries at the next turn end.

### `placement.turn.cut_off`

- **Required fields:** `agentId`, `sessionId`, `turnId`, `hostId`, `cause` (`worker_dropped`, `sleep`), `lastCheckpointId`, `lastCheckpointAt`, `occurredAt`.
- **Failure meaning:** the turn's work after `lastCheckpointAt` is not on the Hub. It runs again when the turn resumes.

### `placement.turn.resumed`

- **Required fields:** `agentId`, `sessionId`, `turnId`, `fromCheckpointId`, `toHostId`, `sessionEpoch` (the new value), `resumeMode` (`native_session`, `fresh_session`), `remoteCommitsAfterCheckpoint` (a count; Lervo did not merge them), `effectsAlreadyMade` (the effect kinds below, observed since the checkpoint), `effectsObservation`, `occurredAt`.
- **Failure meaning:** none. A resume that fails records `placement.move.failed` with stage `start`, and placement evaluates again.

### `placement.turn.superseded`

- **Required fields:** `agentId`, `sessionId`, `turnId`, `hostId`, `staleEpoch`, `currentEpoch`, `supersededCheckpointId`, `externalEffects` (the effect kinds below that hooks observed), `effectsObservation`, `occurredAt`.
- **Failure meaning:** none. The result is kept for 14 days and never applied. A non-empty `externalEffects` puts one quiet line in the conversation. An empty list with `effectsObservation` other than `complete` claims nothing about effects.

### Effect kinds and observation

- **Effect kinds:** `push`, `pull_request_opened`, `pull_request_changed`, `merge`, `tag`, `release`, `issue_comment`, `review_comment`, `message`, and `other` for a classified effect outside this list.
- **`effectsObservation`:** `complete`, `partial`, or `unmanaged`, as [observing effects](checkpoints-and-continuity.md#observing-effects) defines.

## The worker lease

### `host.worker.lease.expired`

- **Required fields:** `hostId`, `lastGrantAt`, `runningTurnCount`, `occurredAt`. The worker writes it to its own event chain and replicates it after reconnect.
- **Failure meaning:** none. From this moment the worker refuses external effects until its next grant.

### `host.effect.refused`

- **Required fields:** `hostId`, `agentId`, `sessionId`, `turnId`, `effect` (an effect kind), `reason` (`lease_expired`), `occurredAt`.
- **Failure meaning:** the effect did not run. The agent sees the refusal and can make the effect again after reconnect. A refusal without this event is still a refusal; the hook result is the authority.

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

### `host.request.refused`

- **Required fields:** `hostId`, `keyKind` (`desktop`, `phone`, `worker`), `operation` (an enumerated request class, such as `host_registry`, `pairing`, `hub_move`, `terminal`, `foreign_session`), `reason` (`key_kind_forbidden`), `occurredAt`.
- **Failure meaning:** the request did nothing. Repeated refusals for one key are attention that needs no owner action.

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

- **Required fields:** `moveId`, `fromHostId`, `toHostId`, `occurredAt`. A step event adds `step` (1 to 5). `hub.move.completed` adds `manifestDigest` and `handoverRecordDigest`. `hub.move.failed` adds `step` and `failureCode` (`turn_wait_timeout` after 20 minutes, `copy_failed`, `digest_mismatch`, `handover_failed`).
- **Failure meaning:** a failure before step 4 changes nothing, and the old Hub stays the Hub. After step 4 the move cannot fail back; a host that missed step 5 reconnects with the handover record later.
