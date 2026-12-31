# ADR-0992: Let the next obligation review a finished batch

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0920](../0920-let-normalization-pass-a-batch-it-cannot-apply.md) (the successor also learns which documents a finished batch rewrote), [ADR-0958](0958-take-turns-between-canonical-assessment-and-normalization.md) (a handed-over batch has its turn before the first assessment)
Amended by: [ADR-1161](1161-pace-normalization-by-the-proposals-agents-have-not-seen.md) (a handed-over batch waits while too many normalization proposals were shown to nobody)
Related: [ADR-0847](../canonical-review/0847-carry-canonical-review-progress-to-the-obligation-that-supersedes-it.md), [ADR-0604](../0604-share-one-review-contract-per-candidate-and-cache-only-accepted-answers.md)

## Context

An obligation belongs to one snapshot of the repository. A changed document supersedes it, and its successor starts with an assessment. A batch that was generated and not yet reviewed was dropped with the obligation. The successor often was superseded too, before normalization had its turn, so nobody reviewed the batch.

Stage events of two repositories on the owner's Mac, from 2026-12-23 to 2026-12-26T06:00Z:

| Figure                                                             | First | Second |
| ------------------------------------------------------------------ | ----- | ------ |
| Obligations with a recorded stage                                  | 58    | 124    |
| Finished batches                                                   | 4     | 90     |
| Of those, reviewed                                                 | 0     | 57     |
| Of those, lost before a review                                     | 4     | 33     |
| Lost batches whose successor ran a generation again                | 1     | 33     |
| Documents in the lost batches                                      | 12    | 99     |
| Of those, unchanged in the successor and waiting for no assessment | 8     | 99     |

The policy and the delegation were the same in all 37 cases. In the first repository about 42 of the 58 obligations were superseded before their first assessment ended.

The rewrites themselves were not lost. The answer cache keeps one accepted answer for each document, by its bytes and the compiler, not by the snapshot. Only the knowledge of which documents were ready for review was lost, and the turn to review them.

## Decision

1. **A superseded obligation hands over the documents of its finished batch.** The successor gets their paths and content hashes when the policy and the delegation are the same and the bytes did not change. Documents that the review of the batch rejected are left out; they carry as rejections (ADR-0920).
2. **An approval is not handed over.** The successor builds the batch from the cached answers, so it is validated against the new snapshot, and an independent reviewer sees it again.
3. **A handed-over batch has its turn before the first assessment.** Assessment goes on after that one batch, whatever becomes of it. A document that waits for its own assessment is not taken early; decision 2 of ADR-0958 stays. An obligation with nothing left to assess keeps the ordinary order: its assessment, canonical review, and canonical integration end without a source, and the batch follows them. Given the turn first, it would never return to those stages, and the obligation could not end.
4. **An obligation that never reached the handed-over batch passes it on.** Once a generation ran in an obligation, what it was handed is spent.
5. **At most three obligations in a row take over one batch.** After that its documents wait for an ordinary turn, so a batch whose review never ends cannot keep the first place.

The rules live in `packages/repository-knowledge-runtime/src/normalization-batch-carry.ts`. `packages/repository-knowledge-runtime/src/convergence-progress-carry.ts` calls it when an obligation is superseded, `packages/repository-knowledge-runtime/src/host.ts` before an assessment, and `packages/repository-knowledge-runtime/src/normalization-generation.ts` when it chooses the documents of a batch.

## States, privacy, and failure meaning

No event type, state, or failure code is added. The private stage data gains `carriedNormalization`: the path and content hash of each document, and `turns`, the number of obligations that took the batch over before. The batch gains `carriedTurns`, absent on a new batch. Neither holds source text. The private proof of `assessment` gains the status `turn_given_to_carried_batch` with the same content.

An earlier version ignores both fields and starts with an assessment, as before.

## Consequences

- A finished batch is reviewed in the first turn of the next obligation, and its unchanged documents cost no second generation call.
- A changed compiler, such as another model, misses the cache. The documents then cost a normal generation call.
- A document held by another writer, parked, or rejected is not taken. When none of the handed-over documents is free, that turn makes an ordinary batch.
- An approved batch that was not applied is reviewed again. That costs one more review call.
- The first assessment of such an obligation starts one batch later. In a repository that changes before every review, up to three obligations in a row start this way.

## Verification

- `packages/repository-knowledge-runtime/test/normalization-batch-carry.test.ts`: what is handed over after a changed document, another policy or delegation, a review, an unused hand-over, and three turns.
- `packages/repository-knowledge-runtime/test/normalization-carry-order.test.ts`: through the real worker, another source changes after a generation. The batch is reviewed before the second assessment, without a second generation call, and applied, and the batch records that it was taken over once. When its review fails, the second assessment follows. When the changed source is deleted and nothing is left to assess, the batch is reviewed once and the obligation ends.
- `packages/repository-knowledge-runtime/test/assessment-normalization-turns.test.ts`: the turn before the first assessment, given once and without a document that waits for its assessment; the handed-over documents come first and are counted; an ordinary choice when they are held or a generation already ran.
- On the owner's Mac, after the release is installed: finished, reviewed, and applied batches of one day in both repositories. Not measured yet.
