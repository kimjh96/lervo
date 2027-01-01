# ADR-0920: Let normalization pass a batch it cannot apply

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0479](0479-park-rejected-semantic-candidates-and-settle-opaque-assets-by-the-delegation-suite.md) (a failed verification at apply can reject a normalization batch), [ADR-0847](canonical-review/0847-carry-canonical-review-progress-to-the-obligation-that-supersedes-it.md) (the successor also carries the normalization cursor and rejections), [ADR-0485](0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md) (new logic also readmits documents that verification refused), [ADR-0435](../repository/canonicalization/0435-continue-normalization-after-canonical-rejection.md) (a failed verification at apply that needs the normalization batch rejects its documents instead of stopping the stage)
Amended by: [ADR-0952](normalization/0952-go-on-past-a-document-whose-answers-the-contract-refuses.md) (answers that Lervo's contract refused are counted and readmitted the same way; the reopening proof is now `refusal_parking_reopened`), [ADR-0958](normalization/0958-take-turns-between-canonical-assessment-and-normalization.md) (while assessments remain, a held batch is left also when no other document is free), [ADR-0992](normalization/0992-let-the-next-obligation-review-a-finished-batch.md) (the successor also learns which documents a finished batch rewrote), [ADR-1161](normalization/1161-pace-normalization-by-the-proposals-agents-have-not-seen.md) (documents that recent commits changed most come before the cursor's order)
Amended by: [ADR-1151](../maintenance/cycle-observation/1151-judge-a-suite-that-failed-in-the-background-band-once-more-outside-it.md) (on macOS a suite that failed in the background band runs once more before any verdict)
Related: [ADR-0902](../maintenance/admission/0902-open-another-obligation-when-a-repository-returns-to-superseded-bytes.md)

## Context

In the 24 hours before 2026-12-23T14:23Z, the `lervo` repository generated and reviewed nine normalization batches and applied none. All nine held the same three documents: `AGENTS.md`, `docs/architecture/data-ownership-and-failure.md`, and `docs/architecture/repository-knowledge.md`. Normalization debt grew from 1,327 to 1,367 documents, and the nine reviews spent 987,511 tokens.

Two causes kept every batch at the front:

- A new commit supersedes the obligation. The successor carried canonical progress (ADR-0847) but not `normalizationCursor` or `normalizationRejections`, so it chose again from the first document.
- Apply settled only broken links as a rejection. Seven applies failed the repository's verification and two were refused with `assignment_path_conflict`. Both stopped the stage without moving the cursor or naming a document to leave out.

The seven verification failures came from a defect in how Lervo applied a batch, which #2162 fixed. The same suite passed without the batch each time. A passing run without the batch therefore shows only that the failure needs the batch. It cannot tell a bad rewrite from a good rewrite that Lervo applied badly.

## Decision

- **The normalization cursor and rejections carry to the successor.** A rejection carries only while its document keeps the rejected bytes. The cursor only says where the next batch starts among documents still pending, so it carries as it is. A generated batch and its approval do not carry.
- **A verification failure is judged once more without the batch.** Apply has already rolled the batch back when the failure arrives. The same suite then runs on those bytes:
  - It passes: the failure needs the batch. Every document of the batch counts one verification refusal with the failed suite and command as the reason, and the cursor moves past the batch. The suite judges the batch as a whole, so no single document is blamed. Each regenerates alone under ADR-0479 and is parked after three rejections and refusals together.
  - It fails verification too: the repository is the cause. The stage stops with the first failure, as before, and no document is charged.
  - It cannot finish: the stage stops with that second failure. Nothing is judged from a check that did not finish.
- **A verification refusal lasts only as long as the logic that made it.** It is counted apart from review rejections and records the evaluation contract of ADR-0485. Under another contract it no longer counts. A document parked with such a refusal is readmitted: the obligation returns from `lifecycle_verification` to `normalization_generation` once per contract. Review rejections still count, because Lervo's apply had no part in them.
- **The status says what refused the document.** A document parked with a verification refusal shows `verification_failed` and the failed command, not `review_rejected`.
- **A document another writer holds is left out while any other is free.** Generation reads the holds before it packs a batch. It leaves held documents out and records their holders. If every pending document is held, it chooses as if nothing were held and apply waits for the holder.
- **Apply leaves a batch that became held after its review.** It does so only when a path the batch writes is held, a source document of the batch is held, and another pending document is free. It checks before it claims anything. The cursor stays, no document is charged, and generation goes on with the free ones. In every other case the claim decides and waits as before.

No limit, attempt count, or check is loosened.

## States, privacy, and failure meaning

No event type, state, or failure code is added. A source in a `knowledge_sources_parked` status gains:

| Field           | Content                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------ |
| `reason`        | `verification_failed`: the repository's verification refused at least one of the document's counted generations    |
| `failedCommand` | The `suiteId` and `commandId` that failed, or null when the suite's private result could not be read. Never output |

The private stage proofs gain:

| Stage                      | Field or status                 | Content                                                                                                                |
| -------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `normalization_generation` | `heldPaths`                     | How many documents were held, and the first 20 with the refusal code and the holder's agent, assignment, and workspace |
| `normalization_apply`      | `batch_held`                    | The same `heldPaths` for the batch that was left                                                                       |
| `normalization_apply`      | `verification_rejected`         | The failed suite and command, the hash of its evidence, and the receipts of the passing run without the batch          |
| `lifecycle_verification`   | `verification_parking_reopened` | The path, content hash, and refusal of each document that new logic readmits                                           |

## Consequences

- The suite runs a second time after a verification failure at apply, and only then.
- One bad rewrite costs its batch neighbors one of their three generations.
- A suite that fails at random can charge a batch it should not. The charge is bounded by the same three generations. Editing a parked document or installing new Lervo logic readmits it.
- While a Lervo apply defect lasts, each new contract applies and verifies the document at most three more times. The evaluation contract changes with every release, so the cost is bounded per release. An answer already generated for the same request is reused.
- A batch whose only held path is an output it would create still waits at the claim. Generation cannot know outputs beforehand, so leaving would bring the same batch back.
- A holder that arrives between the check and the claim is still met by the claim, which waits.
- `knowledge_verification_timed_out` is not attributed to the batch.

## Verification

- `convergence-progress-carry.test.ts`: the cursor and rejections of unchanged bytes carry, and a changed document's rejection does not.
- `normalization-pending.test.ts`: the choice of fresh, regenerating, and held documents, and the cursor's rotation.
- `normalization-rejection.test.ts`: refusals and review rejections count together, and only refusals end with the logic that made them.
- `normalization-readmission.test.ts`: the #2162 case through the real worker. An apply defect parks a good rewrite, the same logic does not try again, new logic with the defect parks it again, and fixed logic applies it without an edit.
- `normalization-apply-settlement.test.ts`: each outcome of the second verification, and when a held batch is left or waits at its claim.
- `convergence-path-hold.test.ts`: the obligation's own assignments hold nothing against it.
- On the owner's Mac, after the release is installed: one day's applied documents and newly added debt in `lervo`, compared with the day above. Not measured yet.
