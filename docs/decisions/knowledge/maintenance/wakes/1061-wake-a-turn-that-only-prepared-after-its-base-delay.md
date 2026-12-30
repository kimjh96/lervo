# ADR-1061: Wake a turn that only prepared after its base delay

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-1048](1048-wake-a-cycle-that-gave-way-after-its-base-delay.md) (a `processed` cycle that only prepared gets the same wake as one that ended `busy`)
Amends: [ADR-1053](../admission/1053-begin-a-turn-with-convergence-after-one-that-never-reached-it.md) (a turn that a reserved preparation ended says so in its outcome)
Amends: [ADR-0602](../0602-wait-on-change-tokens-and-guard-idle-timers.md) (the turn after one that only prepared is not skipped for an unchanged fingerprint)
Amended by: [ADR-1129](../admission/1129-begin-a-turn-with-the-step-that-has-waited-longest.md) (the woken turn begins with the longest wait)
Related: [ADR-0493](../0493-schedule-knowledge-maintenance-by-ready-work-and-safe-effects.md) (the reserved preparation)

## Context

ADR-0493 reserves a freshness preparation in every third turn. When that preparation has work, it ends the turn, and owner turns, comparisons, practice, change review, and convergence do not run. The turn ends as `processed`, so ADR-1048 gave it no wake. It carries the last observation of convergence, which an earlier turn made, and the loop also read that old state to decide whether the next turn could be skipped. When the old state was `idle`, `waiting_authority`, or `attention_required`, an unchanged repository skipped the turn that would have done the rest.

The host log of this Mac from 2026-12-25T14:22Z to 2026-12-28 holds 553 cycle results. In 79 of them a preparation ended the turn while the last observation still named convergence work. The table shows how long the repository then rested before its next cycle.

| Last observation of convergence | Turns | Rested over 10 min | Of these, ended only by a restart of the service |
| ------------------------------- | ----- | ------------------ | ------------------------------------------------ |
| `queued`                        | 40    | 3                  | 2                                                |
| `provider_not_admitted`         | 27    | 3                  | 2                                                |
| Quantum spent                   | 12    | 3                  | 1                                                |

The review of ADR-1048 asked about four rests over 30 minutes: 32, 105, 225, and 282 minutes. After three of them the next result came from a new process, so a restart of the service woke the repository. After the one of 282 minutes the process was the same, and what woke it is unknown, because the log does not say. In all four no deadline was set. The other turns were followed sooner; the log does not name what woke them.

## Decision

1. **A turn that its reserved preparation ended wakes the resident after the base delay, 60 seconds**, or at an earlier due time.
2. **Such a turn counts as work, whatever convergence state it carries.** The next turn is therefore not skipped, and the idle streak starts again.
3. **The outcome says so in `onlyPrepared`.** The worker sets it where it ends the turn, so the loop does not infer it from other fields.

`leftWorkUndone` in `packages/repository-knowledge-runtime/src/resident-cycle.ts` answers for both kinds of cycle, for the wake and for the class.

The cost is bounded. The preparation is reserved in every third turn, so the woken turn takes the usual order and looks at convergence itself. The ordinary rules then apply: a turn that finds nothing rests until something changes. One preparation causes at most one extra turn.

## States, privacy, and failure meaning

`onlyPrepared` is a new optional field of a `processed` outcome, and its only value is `true`. Absent means that the turn went past its preparation. It holds no content. No event or code is new.

## Alternatives rejected

- **Wake only when the carried state names work.** That state is an earlier turn's. The change that woke this turn was not examined, so an `idle` one says nothing about it. ADR-1048 rejected the same condition for a cycle that gave way.
- **Read it from `convergenceObservedAt`.** A turn that finds no earlier observation looks at convergence itself and carries no such time, although its other steps are just as undone.
- **Go on with the other steps in the same turn.** The preparation may have used the turn's provider call and its time, which is why ADR-0493 gave it a turn of its own.

## Verification

- `packages/repository-knowledge-runtime/test/resident-cycle.test.ts` covers five carried states, an earlier due time, and the turn after: it runs although nothing changed, and rests when it finds nothing.
- `packages/repository-knowledge-runtime/test/loop-progress.test.ts` runs the loop itself: such a turn is followed by one more after a minute, and by none within the next hour.
- `packages/repository-knowledge-runtime/test/convergence-first.test.ts` runs the worker: the field is there without an earlier observation, and is absent from a turn that went on.
- Eight planted faults each fail at least one of the 63 tests in these files.
- Not measured yet: an installed release. Count the same rests over one day.
- Not covered: a turn that did look at convergence and left it `queued` or stopped also gets no wake, and some of those rested over 10 minutes. Their cause is not established.
