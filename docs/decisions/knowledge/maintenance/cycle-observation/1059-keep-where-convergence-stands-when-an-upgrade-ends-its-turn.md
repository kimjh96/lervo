# ADR-1059: Keep where convergence stands when an upgrade ends its turn

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-1036](1036-record-where-convergence-stood-when-its-turn-ends.md) (a convergence turn that an upgrade abandons midway also says where convergence stands)
Amends: [ADR-1053](../admission/1053-begin-a-turn-with-convergence-after-one-that-never-reached-it.md) (`convergenceObservedAt` can be on a `busy` outcome too)
Amended by: [ADR-1213](../admission/slot/1213-finish-a-convergence-round-after-its-layout-plan-and-write-no-plan-an-agent-declined.md) (a carried observation shows its debt as the last count, with its time, and not as the present one)
Related: [ADR-0825](../admission/0825-abandon-a-repository-observation-for-a-waiting-upgrade.md) (a repository observation is abandoned for a waiting upgrade), [ADR-0832](../admission/0832-yield-every-long-resident-stage-to-a-waiting-upgrade.md)

## Context

A convergence turn scans the repository before its first stage, and again after its last one when a stage changed something. A waiting upgrade abandons either scan (ADR-0825). The error of an abandoned closing scan left the whole turn, so the cycle ended as `busy` without saying where convergence stood, although its stages had ended and the queue held their results. ADR-1036 accepted this: "whose turn is abandoned midway, has none".

Whether a turn met this depended on when the once-per-second check for an upgrade fell. `packages/repository-knowledge-runtime/test/upgrade-preemption-normalization.test.ts` expects a state after an upgrade during a normalization turn. A review ran it at a load of 35 to 40, and it failed in 6 of 9 runs.

## Decision

1. **An abandoned closing scan ends the turn, not its result.** The turn returns the state that the queue holds, and the cycle carries and records it. Its `debtCounts` is `null`, because the counts of the opening scan are from before the stages. Any other error of that scan fails the turn, as before.
2. **An abandoned opening scan leaves the last observation standing.** The turn looked at nothing, so it records nothing. The `busy` outcome carries the last observation, with its time in `convergenceObservedAt`. Without an earlier observation it carries no `convergence`.

The host says which error means that a scan was abandoned. `packages/repository-knowledge/src/knowledge-convergence-owner.ts` asks through its optional `scanAbandoned` port, so it knows neither upgrades nor their codes. `packages/repository-knowledge-runtime/src/convergence-turn.ts` passes the test for an upgrade, and `packages/repository-knowledge-runtime/src/worker.ts` handles the opening scan.

## States, privacy, and failure meaning

No event, state, or code is new.

- `convergenceObservedAt` is a new optional field of a `busy` outcome. Absent beside a `convergence` means that this cycle made the observation.
- `debtCounts: null` already meant unknown. It never means that no debt is left.
- `convergence` absent from a `busy` outcome means that the cycle gave way before the turn, or that its opening scan was abandoned and no observation exists.

## Alternatives rejected

- **Return the opening counts.** They would show work that the stages finished as still open.
- **Finish the closing scan despite the upgrade.** ADR-0825 exists because a scan of a large repository held an upgrade for an hour or more.
- **Slow the test down or accept both endings in it.** The missing state is the defect. The test only showed it.

## Consequences

After an abandoned closing scan, the recorded observation has no debt counts until the next turn that finishes one. A scheduled retry in a carried observation wakes the resident as it does for any `busy` outcome.

## Verification

- `packages/repository-knowledge/test/knowledge-convergence-owner.test.ts`: an abandoned closing scan returns the settled stage with unknown debt, and any other error fails the turn.
- `packages/repository-knowledge-runtime/test/convergence-scan-abandoned.test.ts`: the test chooses which scan is abandoned, so no case depends on timing. It covers the closing scan, and the opening scan with and without an earlier observation.
- `packages/repository-knowledge-runtime/test/upgrade-priority-yield.test.ts` now expects a state from an upgrade that arrives during the turn, whether it abandons a scan or not.
- Not measured yet: how many `busy` cycles of an installed release that reached convergence carry `convergence`. Count them in the host log, as ADR-1036 says.
