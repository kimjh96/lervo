# ADR-0811: Keep convergence while the resident only changes activity

Status: `proposed`
Decision date: 2026-12-09
Amends: [ADR-0535](0535-project-core-health-with-actor-owned-attention.md) (the live resident check on a health read)
Related: [repository health](../../../specifications/execution/operating-attention/repository-health.md), [ADR-0602](../../knowledge/maintenance/0602-wait-on-change-tokens-and-guard-idle-timers.md) (liveness from presence), pli_1b3d5e2f

## Context

A health read keeps the projected convergence measure only while the resident still runs. Since the first health slice, it also required the live resident state to equal the state recorded in the projection. Any other state turned the measure into `unknown` with `resident_observation_stale_or_changed`.

The resident's states mix two kinds. `idle`, `running` and `busy` describe what a converging resident is doing, and they change on every cycle. `attention`, `waiting` and `stopped` mean that convergence has stopped. The projection is written at the end of a cycle, so it usually records `idle`, and the next change wakes the resident into `running`.

On 2026-12-09 at 01:13Z this repository's turns showed convergence as unknown. The projection recorded `idle`, the live resident was `running`, and 1,177 normalization items were queued. The measure that should have shown the queue was hidden because the resident had started working on it.

## Decision

A health read compares only whether the resident has stopped. It keeps the recorded convergence measure when the live and the recorded resident are both converging or both stopped. It turns the measure into `unknown` with `resident_observation_stale_or_changed` when one is stopped and the other is not: a new stop may be a gap the projection does not show, and a recovery may have closed a gap it shows. A resident that is not running, or a probe that fails, still yields `unknown`.

One function, `residentStateStopped`, names the stopped states. The projection uses it for an owner peer's state, so the projection and the read classify a state the same way.

## Failure meaning and privacy

No event or state is added. The reason `resident_observation_stale_or_changed` keeps its name and now means that the resident stopped or recovered since the projection. The read still records nothing and reads only the resident's own state, so privacy handling does not change.

## Consequences

- An `idle` to `running` change between the projection and the read keeps the measure, so queued work stays visible while the resident works on it.
- A change from `running` to `attention` still hides the recorded measure until the resident's next projection, which it offers after every observation.
- Within the 20-minute projection window, a read can show a measure recorded while `idle` although the resident now runs. The measure is already labeled with its age, so this is no claim that the resident is idle.

## Verification

- `apps/cli/test/repository-health.test.ts`: a projection recorded while `idle` keeps `within_target` when the live resident is `running`, `busy` or `idle`, and becomes `unknown` when it is `attention`, `waiting` or `stopped`. A gap recorded while `attention` stays a gap when the resident is `waiting` and becomes `unknown` when it is `running`. With the earlier equality check, the `running` case fails.
