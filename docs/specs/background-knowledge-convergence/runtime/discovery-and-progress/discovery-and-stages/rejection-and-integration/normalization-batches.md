# Normalization batches that cannot be applied

A normalization batch that cannot be applied never keeps the documents behind it waiting while one of them is free ([ADR-0918](../../../../../../decisions/knowledge/semantics/0918-let-normalization-pass-a-batch-it-cannot-apply.md)).

## Choosing a batch

`packages/repository-knowledge-runtime/src/normalization-pending.ts` decides what normalization may work on, for generation and apply alike. Documents never rejected at their current bytes come first. Rejected ones then regenerate one at a time, at most three generations per content hash, and are parked after that ([ADR-0479](../../../../../../decisions/knowledge/semantics/0479-park-rejected-semantic-candidates-and-settle-opaque-assets-by-the-delegation-suite.md)). Within each group, the choice starts after `normalizationCursor` and wraps around.

A document another writer holds is left out while any other is free. `packages/repository-knowledge-runtime/src/convergence-path-hold.ts` reads the holds through the same rule that would refuse the claim, and the obligation's own assignments do not count. The generation proof names the held documents and their holders in `heldPaths`. When every document is held, the choice ignores the holds and apply waits for the holder.

## Settling a batch at apply

`packages/repository-knowledge-runtime/src/normalization-apply-settlement.ts` decides how a batch leaves apply without being applied. `packages/repository-knowledge-runtime/src/normalization-rejection.ts` records the rejections.

| What happened                                                                                  | Result                                                                                                     | Cursor         |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------- |
| The rewrite broke links                                                                        | The documents that wrote them count one rejection; generation goes on                                      | Past the batch |
| Verification failed, and passes on the rolled-back bytes                                       | Every document of the batch counts one rejection with the failed command as its reason; generation goes on | Past the batch |
| Verification failed, and fails on the rolled-back bytes too                                    | The stage stops with `knowledge_verification_failed`; no document is charged                               | Unchanged      |
| Verification failed, and the second run could not finish                                       | The stage stops with the second run's failure; no document is charged                                      | Unchanged      |
| A path the batch writes and one of its source documents are held, and another document is free | The batch is left before any claim, with `batch_held` and the holders in the proof; generation goes on     | Unchanged      |
| A path the batch writes is held otherwise                                                      | The claim is refused with `assignment_path_conflict` and the stage waits for the holder                    | Unchanged      |

## Progress across obligations

When discovery supersedes an obligation, `packages/repository-knowledge-runtime/src/convergence-progress-carry.ts` hands the successor the normalization cursor and every rejection whose document keeps the rejected bytes. A changed document starts without its earlier rejections. A generated batch and its approval do not carry.
