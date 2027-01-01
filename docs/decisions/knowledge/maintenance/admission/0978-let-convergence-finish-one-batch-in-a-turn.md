# ADR-0978: Let convergence finish one batch in a turn

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0901](0901-give-way-before-a-convergence-turn-repeats-a-stage.md) (a turn makes at most one convergence call), [ADR-0881](0881-give-owner-turn-work-its-own-provider-call.md) (convergence shares a quantum of one call), [ADR-0752](0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md) (a convergence stage needs the turn's one call), [ADR-0493](../0493-schedule-knowledge-maintenance-by-ready-work-and-safe-effects.md) (a scheduling quantum holds one provider call), [ADR-0810](0810-run-background-knowledge-one-call-at-a-time-while-turns-run.md) (convergence may make three provider calls in one resident turn, not one), [ADR-0893](0893-spend-a-convergence-turn-only-on-stages-that-run.md) (convergence may make three provider calls in one resident turn, not one)
Amended by: [ADR-1025](../../documents/freshness/1025-settle-a-stale-document-finding-in-one-reserved-turn.md) (the reserved freshness preparation has a bound of its own too)
Amended by: [ADR-1053](1053-begin-a-turn-with-convergence-after-one-that-never-reached-it.md) (convergence comes first after a turn that never reached it)
Amended by: [ADR-1129](1129-begin-a-turn-with-the-step-that-has-waited-longest.md) (the longest wait comes first)
Amended by: [ADR-1140](1140-let-each-part-of-the-owner-turn-work-make-the-calls-its-own-bound-allows.md) (owner-turn work no longer keeps one call of its own)
Related: [ADR-0574](../../../distribution/0574-admit-upgrades-ahead-of-background-knowledge-cycles.md), [ADR-0810](0810-run-background-knowledge-one-call-at-a-time-while-turns-run.md), [convergence budgets](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/budgets.md), [background convergence admission](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/admission.md), `pli_518bab04`

## Context

ADR-0901 left open whether normalization debt of the `lervo` repository would fall. It does not fall steadily: 1,284 documents was the lower of the two counts that opened `pli_518bab04`, and 1,313 waited at 2026-12-25T19:35Z on CLI 0.105.20.

The refusal that record names, `provider_not_admitted`, is not what holds the debt. The resident log shows it only while a provider pause was in force, from 2026-12-24T17:42Z to 18:11Z, beside `knowledge_provider_paused`. The debt stood still in the hours without it too.

What holds it is the number of turns a batch takes. A batch of three documents needs two generation calls, because at most two documents share one, and one review call. A turn makes one convergence call, so each batch takes three turns. The resident log of `lervo` shows it:

| Day (UTC)             | Cycles | Turns ended with the call spent at generation | Batches applied | Documents applied |
| --------------------- | -----: | --------------------------------------------: | --------------: | ----------------: |
| 2026-12-24            |    118 |                                            33 |              26 |                64 |
| 2026-12-25, to 19:35Z |     49 |                                            15 |              11 |                23 |

About 20 to 30 new documents arrive a day, so on a day with few cycles the debt does not fall. The number of cycles is set by the host's one full-cycle slot. Provider calls filled only 8 to 29 of the 360 minutes examined, so the slot, not the provider, is what runs out.

## Decision

- **Convergence may make three provider calls in one resident turn.** That is what one batch of three documents takes, so a turn that starts a batch can also review and apply it. `CONVERGENCE_CALLS_PER_TURN` in `packages/repository-knowledge-runtime/src/convergence-turn-calls.ts` holds the number.
- **It gets them only while the shared call is left.** Practice learning and change review still run first and still spend the shared call. When one of them did, convergence gets none in that turn, as before.
- **What convergence spends is taken from the shared call.** Document upkeep, which runs after it, still makes no call in a turn where convergence made one.
- **The bound belongs to the host.** Every other repository waits while a turn holds the slot, so a repository's delegation cannot raise it. The delegation's own call budget and stage ceiling still apply below it.

Owner-turn work keeps its own call. The calls of a turn run one after another, and each needs admission of its own, so one background call still runs at a time while turns run (ADR-0810). A waiting upgrade still ends the turn between any two stages. A one-shot worker keeps its ceiling. No event, state, or reason code is added.

### Alternatives

- **Raise the shared quantum to three.** Practice learning, change review, and document upkeep could spend it, and convergence would still take several turns.
- **Take the number from the delegation.** One repository's delegation would then decide how long the others wait.
- **Remove the bound.** A turn could then spend all eight calls of a delegated batch while other repositories wait.
- **Give convergence a quantum the rest of the turn does not see.** Document upkeep would add a call to every cycle, and its edits move the snapshot convergence is working on.
- **Run more than one full cycle at a time.** That changes how much background work the Mac carries, which is a larger decision than this cause needs.

## Consequences

- A batch that needs three calls can settle in one turn instead of three, for the same number of calls.
- A repository can hold the slot up to two calls longer in a turn, so the others can wait longer for it. On 2026-12-25 the median wait was 6.6 minutes for `lervo` and 10.5 to 31.5 minutes for six other repositories, and `lervo` held the slot for a median of 8.9 minutes. These are the figures to compare with. If the others wait clearly longer without the debt falling, the bound goes back to one.
- Whether the debt falls is unknown until one day is measured on an installed build.

## Verification

- `packages/repository-knowledge-runtime/test/convergence-moving-repository.test.ts`: another repository always waits and a document is committed before every turn. With the resident's calls, one turn generates, reviews, and applies a batch of three, with and without a foreground turn running. With one call a turn, the ADR-0901 case still holds.
- `packages/repository-knowledge-runtime/test/convergence-turn-calls.test.ts`: convergence gets no call once the shared one is spent, and what it spends, also when it fails, is taken from the shared call.
- `packages/repository-knowledge-runtime/test/loop-progress.test.ts`: the resident passes one shared call and the convergence bound.

## Rollout

1. The bound, the tests, the specification, and this record land in one pull request.
2. The change reaches the Mac with the next CLI release.
3. After one installed day, the debt of `lervo` is read against 1,284 documents, with the batches applied and each repository's wait for the slot against the figures above.
