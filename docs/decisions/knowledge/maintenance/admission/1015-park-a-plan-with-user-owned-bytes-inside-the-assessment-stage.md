# ADR-1015: Park a plan with user-owned bytes inside the assessment stage

Status: `accepted`
Decision date: 2026-12-27
Amends: [ADR-0485](../../semantics/0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md) (parking a plan that rewrites user-owned bytes no longer ends the assessment stage)
Amended by: [ADR-1213](slot/1213-finish-a-convergence-round-after-its-layout-plan-and-write-no-plan-an-agent-declined.md) (a plan an agent declined is parked inside the stage too)
Related: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0901](0901-give-way-before-a-convergence-turn-repeats-a-stage.md), [ADR-0978](0978-let-convergence-finish-one-batch-in-a-turn.md), `pli_072e4daa`

## Context

Assessment starts with the lifecycle prefix: it plans the repository layout before any document is judged. When that plan rewrites user-owned bytes outside the delegated roots, Lervo parks it by its exact hash and never applies it (ADR-0561).

Parking was recorded as a whole stage: `assessment` completed, and `assessment` was queued again. Two rules then met:

- A turn gives way before a stage it already ran (ADR-0901). The queued `assessment` counts as a repeated round, so the turn ended whenever another repository waited.
- An obligation is bound to one source snapshot. The next commit superseded it, and the new snapshot gave the plan a new hash, so the earlier parking no longer matched.

The next turn parked the new plan and ended again. The figures come from the stage records of three repositories on the owner's Mac from 2026-12-25T19:57Z to 2026-12-26T19:57Z, with CLI 0.106.0 to 0.106.4 installed in turn. All 78 records could be read:

| Repository | Completed assessments | Of those, only parked a plan with user-owned bytes | Distinct plan hashes among them |
| ---------- | --------------------- | -------------------------------------------------- | ------------------------------- |
| First      | 33                    | 29                                                 | 29                              |
| Second     | 27                    | 12                                                 | 12                              |
| Third      | 18                    | 0                                                  | 0                               |

In the first repository all 31 obligations that ended were superseded, one batch of documents was applied, and the waiting documents went from 74 to 81.

## Decision

1. **Parking a plan that rewrites user-owned bytes does not end the assessment stage.** The prefix adds the parked plan to the stage data, and the same stage goes on to the turn of a carried normalization batch or to the next assessment. The record of that stage keeps the parked plan.
2. **Everything else that the prefix does still ends the stage.** A blocked plan waits. A plan that is reviewed or applied records its own stage, because it made a provider call or changed files.
3. **Protection of user-owned bytes is unchanged.** The plan is parked by its exact hash with the reason `user_owned_content`, no file is written, and `lervo migrate knowledge --apply <plan-id>` still applies it for the owner.

The prefix and its two outcomes live in `packages/repository-knowledge-runtime/src/lifecycle-prefix.ts`, the parked entry in `packages/repository-knowledge-runtime/src/lifecycle-effect-hold.ts`, and the order inside the stage in `packages/repository-knowledge-runtime/src/host.ts`.

### Alternatives

- **Do not count a stage that made no provider call as a round.** The owner loop would need to know what each stage did, and the parking would still cost a stage and an event for every commit.
- **Match a parked plan by its kind instead of its hash.** A changed plan would never be considered again, although the owner may have resolved what held it.
- **Carry the parked plan to the next obligation.** The hash is new after each commit, so nothing would match.

## States, privacy, and failure meaning

No event, state, field, or failure code is added. For a plan with user-owned bytes, the assessment stage no longer writes the proof status `lifecycle_plan_parked`; the parked entry in the stage data names it. A plan that its review rejects, and an instruction bridge parked by final verification, still write that status. When the assessment waits, its input keeps the parked plan. When it fails by throwing, no parking is recorded, and the next attempt derives the same one from the same bytes.

## Consequences

- A turn that used to end after parking now goes on to assess, so it can spend the provider calls it is allowed. The limits of ADR-0978 are unchanged, but a repository with such a plan can use more calls a day than before.
- A plan whose review rejects it still ends its own stage. If its hash changes with every commit, it costs a round and a provider call each time. None of the 78 assessments above ended that way.
- Whether the first repository's waiting documents fall is unknown until one day is counted on an installed release that holds this change.

## Verification

- `packages/repository-knowledge-runtime/test/convergence-moving-repository.test.ts`: another repository always waits, a commit lands before every turn, and the layout plan rewrites the owner's README each time. A batch is applied within six turns, the plan stays parked as `user_owned_content`, and the README keeps its bytes. Before the change no batch was applied in six turns.
- `packages/repository-knowledge-runtime/test/document-route-move-authority.test.ts`: such a plan is parked without a provider call, and the stage goes on.
- After the release is installed: one day's assessments that only parked a plan, applied batches, and waiting documents for the first two repositories. Not measured yet.
