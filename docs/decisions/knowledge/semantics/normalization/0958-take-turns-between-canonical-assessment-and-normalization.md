# ADR-0958: Take turns between canonical assessment and normalization

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0871](../../repository/canonicalization/scope/0871-let-normalization-debt-reach-its-own-stages-without-canonical-assessment.md) (normalization no longer waits for the whole assessment list), [ADR-0858](../canonical-review/0858-integrate-an-approved-batch-and-judge-its-undecided-sources-alone.md) (the canonical pass no longer ends before normalization starts), [ADR-0604](../0604-share-one-review-contract-per-candidate-and-cache-only-accepted-answers.md) (a stale chain past its bound stops the obligation only after the last assessment), [ADR-0920](../0920-let-normalization-pass-a-batch-it-cannot-apply.md) (a held batch is left while assessments remain, also when no other document is free), [ADR-0472](../../documents/0472-start-absent-integration-refs-and-bound-untyped-stage-failures.md) (while assessments remain, an untyped or a typed transient failure of normalization generation or review ends the turn; it is not retried in place and does not stop the obligation), [ADR-0479](../0479-park-rejected-semantic-candidates-and-settle-opaque-assets-by-the-delegation-suite.md) (while assessments remain, a document whose turn failed comes after every other ready document, also after rejected ones, and after three failed turns at the same bytes it waits for the last assessment), [ADR-0818](../canonical-review/0818-retry-a-review-context-that-could-not-load-and-names-no-document.md) (while assessments remain, a review context that could not load and names no document ends the normalization turn at its first failure; it is not retried up to four times)
Amended by: [ADR-0992](0992-let-the-next-obligation-review-a-finished-batch.md) (a batch handed over by a superseded obligation has its turn before the first assessment), [ADR-1161](1161-pace-normalization-by-the-proposals-agents-have-not-seen.md) (normalization waits while too many of its proposals were shown to nobody, and takes documents that change often first)
Related: [ADR-0434](../../repository/canonicalization/0434-converge-background-canonicalization-normalization-and-knowledge.md), [ADR-0904](../canonical-review/0904-assess-a-document-by-the-bytes-an-approved-integration-left.md)

## Context

One obligation assessed every changed source, and only then normalized its first document. ADR-0871 took documents without a change out of that list. A repository with many changed sources still waits for all of them.

In one repository on the owner's Mac, the current obligation had recorded no normalization stage by 2026-12-25T06:55Z. The last one of any obligation there was recorded on 2026-10-07; from 2026-09-30 until then, 89 obligations recorded 1,377. The current obligation stood at:

| Figure                                        | Count |
| --------------------------------------------- | ----- |
| Sources in the assessment list                | 1,309 |
| Sources the cursor had passed                 | 105   |
| Sources the cursor passed on 2026-12-24       | 63    |
| Documents waiting for normalization           | 379   |
| Of those, already assessed or not in the list | 58    |

The figures come from the input of the last recorded stage: the list that `convergenceAssessmentSources` gives, `canonicalOffset`, and the baseline's `normalizationPaths`. The 58 are 52 documents outside the list and 6 the cursor had passed. The cursor stood at 33 in the last stage before 2026-12-24 and at 96 in the last stage of that day (UTC).

At 63 sources a day the first document would be normalized after about 19 more days. No stage failed. The order alone kept the applied count at zero.

## Decision

1. **Normalization has a turn after every canonical workset that settles.** After an integration, and after a source or a batch is parked, the obligation goes to `normalization_generation`. After one normalization batch it goes back to `assessment` while the canonical cursor has sources left. After the last assessment, normalization runs batch after batch as before, and `lifecycle_verification` still comes last.
2. **A document is assessed before it is normalized.** Generation leaves out each pending document that is still ahead in the assessment list. A baseline counts a normalized document as settled, so a document normalized first would never be assessed. A document that is parked, settled, or not in the list is not waiting for an assessment.
3. **A turn without a batch goes to assessment instead of waiting.** While assessments remain, these end only the turn: no document is ready, every ready document is held by another writer, the delegation covers none of them, or the call ceiling is too low for one batch. The same is true of a batch whose paths are held at apply and of a stale candidate past the bound of ADR-0604. Normalization meets the reason again on its next turn. After the last assessment, each of them waits or stops as it did before.
4. **A failed generation or review ends only its turn while assessments remain.** This holds for every failure that would otherwise stop the obligation with `attention_required` or be retried in place, such as a failed call, a timeout, or a spent call budget. The batch is dropped, the assignment stays recorded as failed, and the proof keeps the cause. After the last assessment the same failure stops or is retried as it was before.
5. **While assessments remain, a document whose turn failed comes after every other ready document.** It may fail three turns at the same bytes. Then it waits for the last assessment. One lost connection therefore does not hold a document back, and a document that always fails costs at most three turns before the end. Each turn is a new batch with its own call budget.
6. **Other failures keep their handling at any time.** A failure that waits for someone (a paused or unadmitted provider, missing capacity, a held path) waits. An uncertain effect, a recovery, changed source bytes, a cancelled run, and a lost lease are handled as in every other stage. A failed apply still stops, because it writes files: canonical integration runs the same verification and would stop the same way.

The rules live in these files:

- Whose turn it is, and which documents wait for their assessment: `packages/repository-knowledge-runtime/src/assessment-normalization-turns.ts`
- Handing the turn to normalization: `packages/repository-knowledge-runtime/src/canonical-integration-stage.ts`, `packages/repository-knowledge-runtime/src/canonical-isolation.ts`, and `packages/repository-knowledge-runtime/src/canonical-target-parking.ts`
- The canonical cursor and the list it walks: `packages/repository-knowledge-runtime/src/assessment-scope.ts`, read by `packages/repository-knowledge-runtime/src/canonical-assessment.ts` and `packages/repository-knowledge-runtime/src/lifecycle-final.ts`, which leaves the coverage check itself to `packages/repository-knowledge-runtime/src/canonical-coverage.ts`
- Ending a failed turn, and which document comes back when: `packages/repository-knowledge-runtime/src/normalization-failed-turn.ts`, called by `packages/repository-knowledge-runtime/src/host.ts`
- What a failure code settles as: `settledConvergenceFailureState` in `packages/repository-knowledge/src/knowledge-convergence-failure.ts`, the only list of the codes that wait or need a recovery
- Leaving out unassessed documents: `packages/repository-knowledge-runtime/src/normalization-pending.ts`
- Ending a turn: `packages/repository-knowledge-runtime/src/normalization-generation.ts`, `packages/repository-knowledge-runtime/src/normalization-apply-stage.ts`, `packages/repository-knowledge-runtime/src/normalization-apply-settlement.ts`, `packages/repository-knowledge-runtime/src/normalization-answer-settlement.ts`, and `packages/repository-knowledge-runtime/src/normalization-stale.ts`

## States, privacy, and failure meaning

No event type, state, or failure code is added. The stage data gains `normalizationFailedTurns`: for each document its content hash, the number of failed turns, and the last failure code. It holds no source text. The stage names stay; only their order inside one obligation changes. The private stage proofs gain three statuses:

| Stage                                              | Status                 | Content                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `normalization_generation`                         | `turn_skipped`         | `reason`, `unassessedDocuments`, the pending documents left out because their assessment is still to come, and `failedTurnDocuments`, those left out after failed turns. The reason is `no_document_ready`, `documents_held` with the holders, or the failure code it would wait for with its dependency |
| `normalization_generation`, `normalization_review` | `turn_failed`          | `failureCode`, the paths of the batch, and the name, the message (at most 8,192 characters), and the process status of the failure. `paths` is empty when the failure came before a batch was chosen                                                                                                     |
| `normalization_apply`                              | `stale_candidate_left` | The identity of the stale candidate                                                                                                                                                                                                                                                                      |

## Consequences

- The first documents are normalized after the first workset, not after the last one.
- Assessments and normalization share the same provider calls, so the assessment list takes more days.
- The total work can grow. When a later workset edits a document that was already normalized, that document is normalized again. Four worksets that all edited one document took 4 normalization calls instead of 1, with the same final text. The most it can add is one normalization for each canonical edit.
- Repeated edits are not rare everywhere. By 2026-12-25T10:11Z the integration receipts of the eight repositories on the owner's Mac held 194 edits of a document. 30 of them (15%) went to a document that the same obligation had edited before. 28 of the 30 are in one repository with 72 edits, where one obligation edited one document 11 times. The other seven repositories had 2 repeats in 122 edits. How many edits reached a document that an earlier turn would already have normalized is unknown. Documents are not held back for a possible later edit, because which source leads to which document is known only after its assessment.
- A failed turn is visible in the private proof and the stage data, not in the status, until the last assessment is over.
- An apply whose verification fails without the batch being at fault still stops an obligation that has assessments left. The current obligation of the repository above had no normalization stage that could have stopped. In another repository, 7 applies stopped with `knowledge_verification_failed` on 2026-12-23.
- In a third repository all 7 generations that ended between 2026-12-24T14:23Z and 2026-12-25T05:56Z failed with `knowledge_compile_failed`. All 7 had the same cause: the contract refused one document's answer. [ADR-0952](0952-go-on-past-a-document-whose-answers-the-contract-refuses.md) settles that cause since v0.105.20; decision 4 covers the failures it leaves out.
- In the repository above, 58 documents are ready at once. The list is walked in path order, and the next waiting document comes after about 120 more assessments. In between, normalization turns are skipped without a provider call. Assessing documents first was not done here, because it changes what canonical review sees first.

## Verification

- `packages/repository-knowledge-runtime/test/assessment-normalization-order.test.ts`: through the real worker, a document is normalized before the last source is assessed, every source is assessed once, and a changed document is assessed before its own rewrite. When every normalization call for one document fails, all sources are still assessed, the document takes exactly three turns before the last of six assessments, and the obligation stops after it.
- `packages/repository-knowledge-runtime/test/assessment-normalization-turns.test.ts`: which documents wait for their assessment, and each reason that ends a turn, with assessments left and without. Failed generations and reviews end the turn, waiting and recovery codes do not, and a failed document comes back after the others.
- `packages/repository-knowledge/test/knowledge-convergence-failure.test.ts`: what each kind of failure code settles as.
- `packages/repository-knowledge-runtime/test/normalization-apply-settlement.test.ts` and `packages/repository-knowledge-runtime/test/normalization-apply-stale.test.ts`: where each settled, held, or stale batch goes.
- On the owner's Mac, after the release is installed: one day's applied documents and assessed sources in the repository above. Not measured yet.
