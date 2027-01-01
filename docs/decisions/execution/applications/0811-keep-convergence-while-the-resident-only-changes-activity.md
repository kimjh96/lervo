# ADR-0811: Keep convergence while the resident only changes activity

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0535](0535-project-core-health-with-actor-owned-attention.md) (the live resident check on a health read)
Amended by: [ADR-1213](../../knowledge/maintenance/admission/slot/1213-finish-a-convergence-round-after-its-layout-plan-and-write-no-plan-an-agent-declined.md) (the debt counts of the last cycle are shown as the last count, and the debt now as unknown)
Related: [repository health](../../../specifications/execution/operating-attention/repository-health.md), [ADR-0602](../../knowledge/maintenance/0602-wait-on-change-tokens-and-guard-idle-timers.md) (liveness from presence), pli_1b3d5e2f

## Context

A health read keeps the projected convergence measure only while the resident still runs. Since the first health slice, it also required the live resident state to equal the state recorded in the projection. Any other state turned the measure into `unknown` with `resident_observation_stale_or_changed`.

The resident's states mix two kinds:

- `idle`, `running` and `busy` describe what a converging resident is doing, and they change on every cycle.
- `attention`, `waiting` and `stopped` mean that convergence has stopped.

The projection is written at the end of a cycle, so it usually records `idle`, and the next change wakes the resident into `running`.

On 2026-12-09 at 01:13Z this repository's turns showed convergence as unknown. The projection recorded `idle`, the live resident was `running`, and 1,177 normalization items were queued. The measure that should have shown the queue was hidden because the resident had started working on it.

## Decision

A health read compares only whether the resident has stopped:

- It keeps the recorded convergence measure when the live and the recorded resident are both converging or both stopped.
- It turns the measure into `unknown` with `resident_observation_stale_or_changed` when one is stopped and the other is not: a new stop may be a gap the projection does not show, and a recovery may have closed a gap it shows.
- A resident that is not running, or a probe that fails, still yields `unknown`.

One function, `residentStateStopped`, names the stopped states. The projection uses it for an owner peer's state, so the projection and the read classify a state the same way.

## Failure meaning and privacy

No event or state is added. The reason `resident_observation_stale_or_changed` keeps its name and now means that the resident stopped or recovered since the projection. The read still records nothing and reads only the resident's own state, so privacy handling does not change.

## Consequences

- An `idle` to `running` change between the projection and the read keeps the measure, so queued work stays visible while the resident works on it.
- A change from `running` to `attention` still hides the recorded measure until the resident's next projection, which it offers after every observation.
- Within the 20-minute projection window, a read can show a measure recorded while `idle` although the resident now runs. The measure is already labeled with its age, so this is no claim that the resident is idle.

## Verification

`apps/cli/test/repository-health.test.ts` covers:

- A projection recorded while `idle` keeps `within_target` when the live resident is `running`, `busy` or `idle`, and becomes `unknown` when it is `attention`, `waiting` or `stopped`.
- A gap recorded while `attention` stays a gap when the resident is `waiting` and becomes `unknown` when it is `running`.
- With the earlier equality check, the `running` case fails.

## Amendment: the projection reads the queue again between cycles

The projection took the convergence state from the record a full cycle writes when it ends. One host runs one full cycle at a time, so a repository waits while the others run. On 2026-12-22 at 18:19Z this repository's record was 54 minutes old, the resident was running and had refreshed the projection 11 minutes before, and convergence was still `unknown` with `source_stale`. Over the 24 hours before 2026-12-22 18:40Z, the records of this repository's processed cycles were inside their 20 minutes for 42% of the time.

The state itself is in the event store, which stays readable between cycles. The projection now reads it there each time a running resident prepares health. Only the debt counts need a repository scan, so they stay those of the last full cycle, together with its time.

- **Validity stays 20 minutes, counted from when the resident last moved.** The resident prepares health on a timer, also while a cycle runs, so a preparation does not prove that the cycle moves. The resident records when its cycle or continuity turn last passed a boundary, and the observation takes that time. A stuck cycle therefore ends as `unknown` with `source_stale` 20 minutes later. A resident with no work in flight, or whose cycle waits for the host's full-cycle admission, counts as moving.
- **Limits.** One step that runs longer than 20 minutes without a boundary also reads as `unknown` until it ends. A repository that waits behind another repository's stuck cycle keeps its state as `partial`, because it cannot tell a stuck holder from a slow one; the holder's own repository becomes `unknown`.
- **An empty queue is not proof.** A change that the due cycle has not looked at is not in the queue. While the resident is `running` or `busy` and the last scan is older than 20 minutes, a measure within target is `partial` with reason `repository_scan_pending`. The compact line lists it as unknown, and the stored measure keeps the state and its time.
- **Cost follows what is new.** The repeated read resumes from the last convergence event it folded and starts over when that event is gone. On this repository's live store (707 MB, about 2,650 convergence events), 60 paired reads took 186 ms at p95 from the start and 0.55 ms resumed, on a busy Mac, with equal rows each time.

`repository_scan_pending` is a new reason with no new field. It holds no repository content, so privacy handling does not change.

The tests are:

- `apps/cli/test/repository-health-reobservation.test.ts`
- `apps/cli/test/repository-health-stuck-cycle.test.ts`
- `packages/repository-knowledge-runtime/test/resident-progress.test.ts`
- `packages/repository-knowledge-runtime/test/loop-progress.test.ts`
- `packages/repository-knowledge-runtime/test/worker-boundaries.test.ts`
- `packages/repository-knowledge-runtime/test/convergence-replay-cache.test.ts`
- `packages/repository-knowledge-runtime/test/convergence-reobservation.test.ts`
- `packages/repository-knowledge/test/knowledge-convergence-replay.test.ts`
