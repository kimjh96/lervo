# ADR-0901: Give way before a convergence turn repeats a stage

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0893](0893-spend-a-convergence-turn-only-on-stages-that-run.md) (a waiting repository is given way to after each stage), [ADR-0752](0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md) (every stage needs a call left), [ADR-0485](../../semantics/0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md) (the holder stops between any two stages for another repository)
Amended by: [ADR-0978](0978-let-convergence-finish-one-batch-in-a-turn.md) (a turn may make three convergence calls)
Amended by: [ADR-0982](0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (past 10 minutes with a repository waiting, a turn also stops inside a round)
Amended by: [ADR-1028](1028-let-a-convergence-round-finish-past-the-share-of-the-slot.md) (only past 20 minutes)
Amended by: [ADR-1179](slot/1179-pass-a-waiter-that-does-not-take-its-turn.md) (an upgrade that the holder went past counts as waiting for it only once it asks again)
Amended by: [ADR-1213](slot/1213-finish-a-convergence-round-after-its-layout-plan-and-write-no-plan-an-agent-declined.md) (an assessment that only applied a plan has not had its round yet)
Related: [ADR-0574](../../../distribution/0574-admit-upgrades-ahead-of-background-knowledge-cycles.md), [ADR-0871](../../repository/canonicalization/scope/0871-let-normalization-debt-reach-its-own-stages-without-canonical-assessment.md), [convergence budgets](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/budgets.md), `pli_1d310a0f`

## Context

ADR-0893 reached the Mac with CLI 0.105.5. Normalization debt of the `lervo` repository still rose: 1,305 documents at 2026-12-22T03:21Z, 1,345 at 2026-12-23T01:43Z, and 1,346 at 03:03Z. The event store holds no normalization stage since 2026-11-28T00:13Z.

From 2026-12-22T03:26Z the resident log names 57 cycles of this repository: 52 processed and 5 stopped for an upgrade. Four of the 52 ran a stage, and each ran exactly one, `assessment`. The next cycle, at 2026-12-23T03:09Z on 0.105.5, did the same. The other cycles cleared an ended delivery or found the shared call spent, which ADR-0893 and ADR-0881 have since fixed.

The remaining cause is where a turn stops:

- **The turn gave way after a stage whose result does not outlive a repository change.** Another repository almost always waits for the full cycle, so every turn ended after its first stage. An obligation is bound to one source snapshot. Before its next turn the repository had changed, the obligation was superseded, and the new one started at `assessment` again.
- **A spent call also refused stages that make no call.** `normalization_apply` only writes what the review approved, but it waited for a turn with a call left. By then the review it applies belonged to a superseded obligation.

A generated document survives a change, because its cache is keyed by content. A review does not. The earlier stages of `lervo` have nothing to assess, so they are cheap to repeat but were never followed by the stage that does the work.

## Decision

- **A turn gives way only before a stage it already ran.** The owner asks `shouldYield`, which covers the 30-second budget and a waiting repository, when the next stage would start another round. Within one round the turn goes on until it needs a provider call it no longer has.
- **A waiting upgrade still stops the turn between any two stages.** It has its own input, `shouldStop`, so ADR-0574 does not depend on the round.
- **`canonical_integration` and `normalization_apply` are admitted without a call left.** They never call a provider. A stage missing from that set waits for a call, which costs a turn but never makes an unadmitted call.

No limit is raised and nothing is counted differently. A turn still makes at most one convergence call and runs at most eight stages. No event, state, or reason code is added.

### Alternatives

- **Raise the 30 seconds.** The waiting repository, not the budget, ended most turns, and discovery and stage time grow with the repository.
- **Carry every stage result to the obligation that supersedes it.** The review is bound to the exact snapshot it saw. Carrying it would weaken that binding to save three cheap stages.
- **Never give way to a waiting repository.** One repository could then hold the slot for eight stages, which is what ADR-0485 stopped.

## Consequences

- A turn can pass 30 seconds by the rest of its round, and a waiting repository waits for that round: at most one convergence call plus the stages that make none.
- The reviewed batch of `lervo` holds three documents. They take two generation calls and one review call, so three turns settle at most three documents. New documents compete with that: 41 arrived in the 22 hours before 01:43Z. Whether the debt falls, and how fast, is unknown until it is measured on an installed build.
- When fewer documents wait than one batch holds and a new one arrives before every turn, each turn spends its call on the new document and the review waits. The batch fills after a few documents, and then the backlog settles first.
- A repository whose uncommitted changes need canonical assessment before every turn spends its call there. That order is unchanged.

## Verification

- `packages/repository-knowledge-runtime/test/convergence-moving-repository.test.ts`: another repository always waits, a document is committed before every turn, each turn has one call, and a batch of three documents is applied within six turns.
- `packages/repository-knowledge/test/knowledge-convergence-owner.test.ts`: a turn finishes its round and gives way before the next, an upgrade stops it inside a round, and the turn is told which stage it is asked to admit.
- `packages/repository-knowledge-runtime/test/foreground-share-fairness.test.ts`: with the call spent, the two stages without a call are admitted and the others are not.

## Rollout

1. The owner loop, the admission of the two stages, the tests, and this record land in one pull request.
2. The change reaches the Mac with the next CLI release.
3. After the install, stage records and `normalization.pendingDocuments` of `lervo` are read per cycle, against 1,346 documents at 2026-12-23T03:03Z.
