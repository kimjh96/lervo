# ADR-0958: Take turns between canonical assessment and normalization

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0871](../../repository/canonicalization/scope/0871-let-normalization-debt-reach-its-own-stages-without-canonical-assessment.md) (normalization no longer waits for the whole assessment list), [ADR-0858](../canonical-review/0858-integrate-an-approved-batch-and-judge-its-undecided-sources-alone.md) (the canonical pass no longer ends before normalization starts), [ADR-0604](../0604-share-one-review-contract-per-candidate-and-cache-only-accepted-answers.md) (a stale chain past its bound stops the obligation only after the last assessment), [ADR-0920](../0920-let-normalization-pass-a-batch-it-cannot-apply.md) (a held batch is left while assessments remain, also when no other document is free)
Related: [ADR-0434](../../repository/canonicalization/0434-converge-background-canonicalization-normalization-and-knowledge.md), [ADR-0479](../0479-park-rejected-semantic-candidates-and-settle-opaque-assets-by-the-delegation-suite.md), [ADR-0904](../canonical-review/0904-assess-a-document-by-the-bytes-an-approved-integration-left.md)

## Context

One obligation assessed every changed source, and only then normalized its first document. ADR-0871 took documents without a change out of that list. A repository with many changed sources still waits for all of them.

In one repository on the owner's Mac, no obligation had recorded a normalization stage by 2026-12-25T06:55Z:

| Figure                                        | Count |
| --------------------------------------------- | ----- |
| Sources in the assessment list                | 1,309 |
| Sources the cursor had passed                 | 105   |
| Sources assessed on 2026-12-24                | 60    |
| Documents waiting for normalization           | 379   |
| Of those, already assessed or not in the list | 58    |

At 60 sources a day the first document would be normalized after about 20 more days. No stage failed. The order alone kept the applied count at zero.

## Decision

1. **Normalization has a turn after every canonical workset that settles.** After an integration, and after a source or a batch is parked, the obligation goes to `normalization_generation`. After one normalization batch it goes back to `assessment` while the canonical cursor has sources left. After the last assessment, normalization runs batch after batch as before, and `lifecycle_verification` still comes last.
2. **A document is assessed before it is normalized.** Generation leaves out each pending document that is still ahead in the assessment list. A baseline counts a normalized document as settled, so a document normalized first would never be assessed. A document that is parked, settled, or not in the list is not waiting for an assessment.
3. **A turn without a batch goes to assessment instead of waiting.** While assessments remain, these end only the turn: no document is ready, every ready document is held by another writer, the delegation covers none of them, or the call ceiling is too low for one batch. The same is true of a batch whose paths are held at apply and of a stale candidate past the bound of ADR-0604. Normalization meets the reason again on its next turn. After the last assessment, each of them waits or stops as it did before.
4. **A failure still stops the obligation.** A failed provider call, a failed verification that is not the batch's fault, and a lost lease are not turns. They stop normalization between two worksets exactly as they stop canonical integration.

The rules live in these files:

- Whose turn it is, and which documents wait for their assessment: `packages/repository-knowledge-runtime/src/assessment-normalization-turns.ts`
- Handing the turn to normalization: `packages/repository-knowledge-runtime/src/canonical-integration-stage.ts`, `packages/repository-knowledge-runtime/src/canonical-isolation.ts`, and `packages/repository-knowledge-runtime/src/canonical-target-parking.ts`
- The canonical cursor and the list it walks: `packages/repository-knowledge-runtime/src/assessment-scope.ts`, read by `packages/repository-knowledge-runtime/src/canonical-assessment.ts` and `packages/repository-knowledge-runtime/src/lifecycle-final.ts`, which leaves the coverage check itself to `packages/repository-knowledge-runtime/src/canonical-coverage.ts`
- Leaving out unassessed documents: `packages/repository-knowledge-runtime/src/normalization-pending.ts`
- Ending a turn: `packages/repository-knowledge-runtime/src/normalization-generation.ts`, `packages/repository-knowledge-runtime/src/normalization-apply-stage.ts`, `packages/repository-knowledge-runtime/src/normalization-apply-settlement.ts`, `packages/repository-knowledge-runtime/src/normalization-answer-settlement.ts`, and `packages/repository-knowledge-runtime/src/normalization-stale.ts`

## States, privacy, and failure meaning

No event type, state, or failure code is added. The stage names stay; only their order inside one obligation changes. The private stage proofs gain two statuses:

| Stage                      | Status                 | Content                                                                                                                                                                                                                                        |
| -------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `normalization_generation` | `turn_skipped`         | `reason`, and `unassessedDocuments`, the pending documents left out because their assessment is still to come. The reason is `no_document_ready`, `documents_held` with the holders, or the failure code it would wait for with its dependency |
| `normalization_apply`      | `stale_candidate_left` | The identity of the stale candidate                                                                                                                                                                                                            |

## Consequences

- The first documents are normalized after the first workset, not after the last one.
- Assessments and normalization share the same provider calls, so the assessment list takes more days. The total work is the same.
- A failure in normalization can now stop an obligation that still has assessments left.
- In the repository above, 58 documents are ready at once. The list is walked in path order, and the next waiting document comes after about 180 more assessments. In between, normalization turns are skipped without a provider call. Assessing documents first was not done here, because it changes what canonical review sees first.

## Verification

- `packages/repository-knowledge-runtime/test/assessment-normalization-order.test.ts`: through the real worker, a document is normalized before the last source is assessed, every source is assessed once, and a changed document is assessed before its own rewrite.
- `packages/repository-knowledge-runtime/test/assessment-normalization-turns.test.ts`: which documents wait for their assessment, and each reason that ends a turn, with assessments left and without.
- `packages/repository-knowledge-runtime/test/normalization-apply-settlement.test.ts` and `packages/repository-knowledge-runtime/test/normalization-apply-stale.test.ts`: where each settled, held, or stale batch goes.
- On the owner's Mac, after the release is installed: one day's applied documents and assessed sources in the repository above. Not measured yet.
