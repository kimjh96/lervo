# ADR-0148: Durable Command Artifact Cleanup Runtime

- Status: `superseded`
- Decision date: 2026-08-22
- Superseded by [ADR-0694](../hosts/0694-retire-the-hub-and-work-on-one-mac.md): it removed the Hub cleanup loop.

## Context

ADR-0147 defines one bounded cleanup cycle but not durable scheduling or cursor recovery. Memory-only timers restart scans, multiple Hub processes duplicate work, shutdown can race stores, and one shared URI may have unbounded delivery purges.

## Decision

The cleanup loop composes only CAS inventory/deletion, retention claim/purge, and a schedule store. It runs hourly by default, continues after one second when work remains or objects fail, and retries cycle or schedule failure after one minute using fixed codes. Runtime leases default to five minutes and cap at thirty minutes. Cycles and waits are serial.

Candidate time is fixed at cycle start. Claim completion/release and scheduler completion use fresh clock values. Abort prevents new work and waits for any bounded cycle to finish safely.

`@lervo/hub-sync-sqlite` stores one `command_artifact_cleanup` singleton with durable cursor, next time, active lease coordinates, cumulative count, last outcome/time, bounded completion counts, continuation, and fixed failure. `next time` initially equals epoch. `BEGIN IMMEDIATE` makes one process the owner; expired leases resume at the same cursor. Only the matching unexpired owner may update completion or failure. Deletion is prohibited, and full audits validate all relationships.

Claims contain no delivery array. Each completion purges at most 100 deliveries. Remaining references produce `partial`, close the claim, and are reclaimed later; idempotent CAS deletion makes later batches safe. Until final `completed`, unpurged references remain `cleanup_claimed` and new authorship conflicts. A cycle has at most 100 claims and 100 purges per claim.

`createHubServer` remains storage-neutral. Only `attachHubArtifactCleanupLifecycle` or `createHubServerWithArtifactCleanup` starts cleanup after listening and aborts it on close, exposing `settled` and `stop` so stores close afterward. Only one lifecycle may attach to a server. Background errors expose only `artifact_cleanup_runtime_failed`.

Scheduler state stores only safe worker, cursor, times, counts, and fixed codes. Its states are not command or content-use evidence. `artifact_cleanup_cycle_failed` preserves the cursor and schedules retry. Runtime failure means even durable failure closure was impossible. Conflicts prevent stale owners from overwriting. `partial` is normal continuation.

## Consequences

Fixtures verify competing workers, lease takeover, restart cursor, retry timing, serial operation, server lifecycle ordering, sanitized failures, fresh completion time, 101 shared deliveries split 100+1, and `cleanup_claimed` between batches. The runtime is not attached to user CAS by these tests.
