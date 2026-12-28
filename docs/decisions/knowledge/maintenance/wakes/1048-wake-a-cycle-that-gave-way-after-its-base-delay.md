# ADR-1048: Wake a cycle that gave way after its base delay

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0602](../0602-wait-on-change-tokens-and-guard-idle-timers.md) (a cycle that gave way is a known deadline of the resident loop), [ADR-1036](../cycle-observation/1036-record-where-convergence-stood-when-its-turn-ends.md) (a yielded cycle also wakes after its base delay when that comes before the scheduled retry)
Amended by: [ADR-1061](1061-wake-a-turn-that-only-prepared-after-its-base-delay.md) (a turn that only prepared gets the same wake)
Related: [ADR-0574](../../../distribution/0574-admit-upgrades-ahead-of-background-knowledge-cycles.md), [ADR-0595](../0595-back-off-held-and-failing-residents-and-refresh-health-only-on-change.md), [ADR-0982](../admission/0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md)

## Context

A resident cycle gives the host-wide slot to a waiting upgrade or repository and ends as `busy` with its work undone. ADR-0574 says the resident then runs again after its base delay. ADR-0602 replaced the interval behind that sentence with one timer for the earliest known deadline, and a cycle that gave way was not among the deadlines. Such a cycle woke again only for a repository change or for work that already had a due time. The upgrade or repository it gave way to changes nothing in its own repository, so nothing else woke it.

The host log of this Mac from 2026-12-24T01:55Z to 2026-12-27T20:25Z holds 1,137 cycle results. The table shows the time from a cycle that gave way to the next result of the same repository, holds apart.

| Why the cycle ended `busy`        | Cycles | Median | Longest   | Over 60 min | Over 180 min |
| --------------------------------- | ------ | ------ | --------- | ----------- | ------------ |
| Gave way to an upgrade            | 54     | 23 min | 1,897 min | 12          | 4            |
| Gave way to another repository    | 58     | 37 min | 104 min   | 14          | 0            |
| No reason named (a lock was held) | 18     | 31 min | 707 min   | 4           | 4            |

These times include the wait for the slot and restarts of the service. How many of the long ones had work left is unknown, because the log does not say.

## Decision

1. **A cycle that ended `busy` wakes the resident after the base delay, 60 seconds**, or at an earlier due time or scheduled retry. This holds for every `busy` outcome except the owner's hold.
2. **The owner's hold (`repository_owner_hold`) has no such wake.** That cycle did nothing, and a change of the hold wakes the resident (ADR-0595).

`residentNextCycleAt` in `packages/repository-knowledge-runtime/src/resident-cycle.ts` owns the decision.

The cost is bounded. A resident that wakes while the slot is taken waits in line for it and does not run again until it is admitted. A `busy` outcome resets the idle streak, so the delay stays 60 seconds while the cycle keeps giving way, and the ordinary rules apply once a cycle ends otherwise.

## States, privacy, and failure meaning

No event, state, code, or stored field is new. The decision reads the outcome that the cycle already returns.

## Alternatives rejected

- **Wake only when the cycle can show that work is left.** A cycle that gave way before discovery does not know, and its silence would look like a settled repository.
- **Let the waiter wake the cycles that gave way to it.** The waiter can end or fail without doing so, and the same wake would need a second path for each kind of waiter.
- **Correct the sentence in ADR-0574 instead.** Work would then stay undone until someone changed the repository.

## Verification

- `packages/repository-knowledge-runtime/test/resident-cycle.test.ts` covers three `busy` outcomes with no due time, one already due, one earlier than the base delay, and one later, and the outcomes that get no such wake: a hold, and a cycle that finished. With the wake removed, 3 of its 36 tests fail. Extending the wake to a hold, limiting it to named reasons, or extending it to every finished cycle fails 1 test each.
- `packages/repository-knowledge-runtime/test/loop-progress.test.ts` runs the loop itself: a cycle that gave way runs again after a minute, and a finished one does not run again within an hour.
- Not measured yet: an installed release. Count the same gaps over one day, and name the cause of each one over 60 minutes (26 of 112 cycles that gave way, before).
