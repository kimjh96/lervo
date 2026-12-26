# ADR-0893: Spend a convergence turn only on stages that run

Status: `proposed`
Decision date: 2026-12-23
Amends: [ADR-0493](../0493-schedule-knowledge-maintenance-by-ready-work-and-safe-effects.md) (when the 30 seconds of deterministic work start), [ADR-0752](0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md) (what counts as a stage between two yield checks)
Amended by: [ADR-0901](0901-give-way-before-a-convergence-turn-repeats-a-stage.md) (a turn gives way before it repeats a stage), [ADR-0978](0978-let-convergence-finish-one-batch-in-a-turn.md) (convergence may make three provider calls in one resident turn, not one)
Related: [ADR-0881](0881-give-owner-turn-work-its-own-provider-call.md), [ADR-0847](../../semantics/canonical-review/0847-carry-canonical-review-progress-to-the-obligation-that-supersedes-it.md), [convergence budgets](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/budgets.md), `pli_1d310a0f`

## Context

ADR-0881 gave convergence its own provider call and reached the Mac with 0.105.3 on 2026-12-22T14:19Z. Normalization debt of the `lervo` repository still did not fall: 1,330 documents at 15:35Z and 1,334 at 15:58Z. The event store shows two causes.

- **The turn's 30 seconds were spent before its first stage.** The clock started with the turn, before retention, owner-turn work, and repository discovery. In the cycle of 15:56Z, discovery took about 110 seconds. The yield check was therefore already true after the first delivery, so a turn ran one stage at most. A stage with nothing to do makes no provider call but still took a whole turn.
- **A delivery whose obligation had ended counted as that one stage.** When the baseline moves, the predecessor ends as `superseded` and its delivery stays in the outbox. Deliveries are claimed oldest first. The cycles of 15:35Z and 15:58Z each cleared one such delivery and ran no stage. Eleven more stood before the newest obligation, and each move of `main` added another.

An obligation needs three canonical stages before normalization. From 2026-12-13 to 2026-12-22, 125 obligations were opened. 24 finished assessment, 12 canonical review, and 5 canonical integration. None finished normalization generation. Two consecutive stages were never less than 30 seconds apart.

## Decision

- **The 30 seconds start when the turn first asks to run a stage.** Work before convergence has its own bounds and no longer spends this one. The limit itself is unchanged and has one name, `CONVERGENCE_STAGE_WORK_MILLISECONDS`.
- **Clearing a delivery of an ended obligation is not a stage.** It spends neither the stage ceiling nor the yield check that follows a stage. The turn goes on to the next delivery.

Unchanged: `stageAdmitted` is asked before every claim, a turn still makes at most one convergence call, at most eight stages run in a cycle, and a repository that waits for the full cycle is given way to after each stage. No event, state, or reason code is added.

### Alternatives

- **Raise the 30 seconds.** Discovery grows with the repository, so any fixed number is spent again later.
- **Claim the newest delivery first.** Ended deliveries would then stay in the outbox and count against its bound.
- **Acknowledge the predecessor's delivery when it is superseded.** It fits new predecessors, but not the deliveries already waiting or those of obligations that end in another way. The claim loop has to handle an ended obligation in any case.

## Consequences

- Stages without a provider call can follow one another in one turn, so an obligation can reach normalization before the baseline moves again.
- A turn can last up to 30 seconds of stage work longer than before, plus the stage that crosses the limit.
- Clearing is bounded by the outbox: each claim acknowledges one row, and clearing appends no event.
- `main` can still move before normalization settles. How fast the debt falls is unknown until it is measured on an installed build.

## Verification

- `packages/repository-knowledge/test/knowledge-convergence-owner.test.ts`: with a turn that yields after every stage and three ended deliveries in front, one cycle clears them and runs the newest obligation's stage. When clearing counts as a stage again, this test and the successor test fail.
- `packages/repository-knowledge-runtime/test/convergence-stage-turn.test.ts`: work before the first stage does not spend the budget, and the stages do. When the clock starts with the turn, the first test fails.
- `packages/repository-knowledge-runtime/test/convergence-own-call.test.ts`: when the work before convergence takes the whole 30 seconds in every turn, a worker turn still runs more than one stage. The fixture settles in five turns of 1, 4, 1, 3, and 1 stages. When the clock starts with the turn, it takes ten turns of one stage.

## Rollout

1. The claim loop, the stage budget, the tests, and this record land in one pull request (Haru).
2. The change reaches the Mac with the next CLI release.
3. After the install, stage records and `normalization.pendingDocuments` of the `lervo` repository are read per cycle, against 1,334 documents at 2026-12-22T15:58Z.
