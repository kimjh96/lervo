# ADR-1036: Record where convergence stood when its turn ends

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0574](../../../distribution/0574-admit-upgrades-ahead-of-background-knowledge-cycles.md) (a yielded cycle whose convergence scheduled a retry wakes the resident for that attempt)
Amended by: [ADR-1048](../wakes/1048-wake-a-cycle-that-gave-way-after-its-base-delay.md) (the resident also wakes after its base delay when that comes first)
Amended by: [ADR-1053](../admission/1053-begin-a-turn-with-convergence-after-one-that-never-reached-it.md) (a turn that only prepared records no observation)
Amended by: [ADR-1059](1059-keep-where-convergence-stands-when-an-upgrade-ends-its-turn.md) (a turn that an upgrade abandons midway also says where convergence stands)
Amended by: [ADR-1065](../../documents/links/1065-compare-decision-records-beside-the-cycles.md) (the outcome no longer carries `comparedBacklog`)
Related: [ADR-0562](../../../foundation/0562-one-relation-web-one-context-assembler-and-a-stop-ledger.md), [ADR-0832](../admission/0832-yield-every-long-resident-stage-to-a-waiting-upgrade.md), [ADR-0930](../../documents/links/0930-compare-each-new-decision-record-with-the-older-ones.md), [ADR-0982](../admission/0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md)

## Context

A resident cycle recorded the maintenance observation only at its very end. The steps after convergence (the backlog comparison, back links, and freshness) can give the host-wide slot to a waiting upgrade or repository. When one did, the cycle ended as `busy` before the recording. The convergence state its finished turn had returned, the change-review outcomes, and the comparison and back-link results were then in neither the outcome, the observation, nor the host log. A retry that convergence had scheduled was lost to the resident's wake time in the same way.

In the host log of this Mac from 2026-12-24T01:55Z to 2026-12-27T11:30Z, 1,077 cycle lines hold a result and 178 of them are `busy`. Convergence had run in 57 of those 178, and none of the 57 says where it stood. How many of the 57 gave way after the convergence turn had ended, rather than during it, is unknown, because the log does not tell the two apart.

## Decision

1. **The cycle records where convergence stood as soon as that is known**, before any later step starts. The record has the same content and source as before.
2. **A `busy` outcome carries what the finished steps found:** `outcomes`, `convergence`, `comparedBacklog`, and `backLinks`, each only when its step ended. What counts for `convergence` is whether the convergence turn returned a state. A cycle that gives way before the turn, or whose turn is abandoned midway, has none, and has neither `convergence` nor a new observation. A turn that ends early for the waiter, between two of its stages, does return its state, and the cycle carries and records it. Absent therefore means not known, never settled.
3. **A `busy` outcome with a scheduled retry wakes the resident for that attempt**, as a `processed` one does, or after the base delay when that comes first (ADR-1048). Health stays `busy` with the reason the cycle gave way.

`packages/repository-knowledge-runtime/src/worker.ts` owns when the state is recorded, `packages/repository-knowledge-runtime/src/convergence-record.ts` what the record adds to it, `packages/repository-knowledge-runtime/src/worker-cycle-contract.ts` what an outcome carries, and `packages/repository-knowledge-runtime/src/resident-cycle.ts` the wake time.

## States, privacy, and failure meaning

No event, state, or code is new. The four fields already existed on a `processed` outcome and hold the same content there. An observation that cannot be written fails the cycle, as before; it now does so before the later steps run. A stop whose private evidence cannot be read is recorded without its cause, as before. An event store that cannot be read while the cause is looked up now fails the cycle with its own error; before, that error was dropped.

## Alternatives rejected

- **Record again at the end of the cycle as well.** The later steps do not change the convergence state the cycle holds, so the second write would only repeat the first with a newer time.
- **Report a cycle that gave way as `processed`.** Its remaining work would look finished.

## Consequences

The observation's time is now the end of the convergence turn, not the end of the cycle, so it can be older by the length of the later steps.

## Verification

- `packages/repository-knowledge-runtime/test/upgrade-priority-yield.test.ts` gives way before each of the three later steps, and once before convergence. `packages/repository-knowledge-runtime/test/long-stage-upgrade-yield.test.ts` gives way during freshness. `packages/repository-knowledge-runtime/test/cycle-convergence-record.test.ts` covers the other places that record a state (an interrupted apply found before or during convergence, and a cycle that freshness preparation ended), the recorded cause of a stop, and the error of an event store that cannot be read. An upgrade that arrives during the turn leaves a state whether it abandons a scan or lets the turn end (ADR-1059). `packages/repository-knowledge-runtime/test/resident-cycle.test.ts` covers the wake time. With the previous source, the cases about a cycle that gives way and its wake time fail; removing any one of the recording places fails its own case.
- Not measured yet: how many `busy` cycles of an installed release carry `convergence`. Count the host log lines whose result is `busy` and holds it.
