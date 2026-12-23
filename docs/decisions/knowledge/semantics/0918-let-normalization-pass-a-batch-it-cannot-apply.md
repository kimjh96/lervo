# ADR-0918: Let normalization pass a batch it cannot apply

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0479](0479-park-rejected-semantic-candidates-and-settle-opaque-assets-by-the-delegation-suite.md) (a failed verification at apply can reject a normalization batch), [ADR-0847](canonical-review/0847-carry-canonical-review-progress-to-the-obligation-that-supersedes-it.md) (the successor also carries the normalization cursor and rejections)
Related: [ADR-0435](../repository/canonicalization/0435-continue-normalization-after-canonical-rejection.md), [ADR-0902](../maintenance/admission/0902-open-another-obligation-when-a-repository-returns-to-superseded-bytes.md)

## Context

In the 24 hours before 2026-12-23T14:23Z, the `lervo` repository generated and reviewed nine normalization batches and applied none. All nine held the same three documents: `AGENTS.md`, `docs/architecture/data-ownership-and-failure.md`, and `docs/architecture/repository-knowledge.md`. Normalization debt grew from 1,327 to 1,367 documents, and the nine reviews spent 987,511 tokens.

Two causes kept every batch at the front:

- A new commit supersedes the obligation. The successor carried canonical progress (ADR-0847) but not `normalizationCursor` or `normalizationRejections`, so it chose again from the first document.
- Apply settled only broken links as a rejection. Seven applies failed the repository's verification and two were refused with `assignment_path_conflict`. Both stopped the stage without moving the cursor or naming a document to leave out.

The seven verification failures had a cause outside the batch, which #2162 fixed. The batch still had no way past a failure that is its own.

## Decision

- **The normalization cursor and rejections carry to the successor.** A rejection carries only while its document keeps the rejected bytes. The cursor only says where the next batch starts among documents still pending, so it carries as it is. A generated batch and its approval do not carry.
- **A verification failure is judged once more without the batch.** Apply has already rolled the batch back when the failure arrives. The same suite then runs on those bytes:
  - It passes: the rewrite is the cause. Every document of the batch counts one rejected generation with the failed suite and command as the reason, and the cursor moves past the batch. The suite judges the batch as a whole, so no single document is blamed. Each regenerates alone under ADR-0479 and is parked after its third rejection.
  - It fails verification too: the repository is the cause. The stage stops with the first failure, as before, and no document is charged.
  - It cannot finish: the stage stops with that second failure. Nothing is judged from a check that did not finish.
- **A document another writer holds is left out while any other is free.** Generation reads the holds before it packs a batch. It leaves held documents out and records their holders. If every pending document is held, it chooses as if nothing were held and apply waits for the holder.
- **Apply leaves a batch that became held after its review.** It does so only when a path the batch writes is held, a source document of the batch is held, and another pending document is free. It checks before it claims anything. The cursor stays, no document is charged, and generation goes on with the free ones. In every other case the claim decides and waits as before.

No limit, attempt count, or check is loosened.

## States, privacy, and failure meaning

No event type, state, or failure code is added. The private stage proofs gain:

| Stage                      | Field or status         | Content                                                                                                                |
| -------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `normalization_generation` | `heldPaths`             | How many documents were held, and the first 20 with the refusal code and the holder's agent, assignment, and workspace |
| `normalization_apply`      | `batch_held`            | The same `heldPaths` for the batch that was left                                                                       |
| `normalization_apply`      | `verification_rejected` | The failed suite and command, the hash of its evidence, and the receipts of the passing run without the batch          |

## Consequences

- The suite runs a second time after a verification failure at apply, and only then.
- One bad rewrite costs its batch neighbors one of their three generations.
- A suite that fails at random can charge a batch it should not. The charge is bounded by the same three generations, and editing a parked document readmits it.
- A batch whose only held path is an output it would create still waits at the claim. Generation cannot know outputs beforehand, so leaving would bring the same batch back.
- A holder that arrives between the check and the claim is still met by the claim, which waits.
- `knowledge_verification_timed_out` is not attributed to the batch.

## Verification

- `convergence-progress-carry.test.ts`: the cursor and rejections of unchanged bytes carry, and a changed document's rejection does not.
- `normalization-pending.test.ts`: the choice of fresh, regenerating, and held documents, and the cursor's rotation.
- `normalization-apply-settlement.test.ts`: each outcome of the second verification, and when a held batch is left or waits at its claim.
- `convergence-path-hold.test.ts`: the obligation's own assignments hold nothing against it.
- On the owner's Mac, after the release is installed: one day's applied documents and newly added debt in `lervo`, compared with the day above. Not measured yet.
