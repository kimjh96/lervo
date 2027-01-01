# Normalization batches that cannot be applied

A normalization batch that cannot be applied never keeps the documents behind it waiting while one of them is free ([ADR-0920](../../../../../../decisions/knowledge/semantics/0920-let-normalization-pass-a-batch-it-cannot-apply.md)).

## Taking turns with assessment

`packages/repository-knowledge-runtime/src/assessment-normalization-turns.ts` decides whose turn it is ([ADR-0958](../../../../../../decisions/knowledge/semantics/normalization/0958-take-turns-between-canonical-assessment-and-normalization.md)). While the canonical cursor has sources left, one normalization batch follows each settled canonical workset, and assessment goes on after it. In the tables and rules below, "generation goes on" then means after the next workset.

A pending document whose own assessment is still to come is left out until then. A turn that has no batch to work on ends with `turn_skipped` and its reason in the proof, and goes to assessment:

- `no_document_ready`: no assessed document is pending.
- `documents_held`: another writer holds every ready document.
- `proposals_unshown`: too many normalization proposals wait that no session was shown.
- `knowledge_normalization_outside_delegation` or `knowledge_authority_unavailable`: the delegation covers none of them, or its call ceiling is below the 3 calls that one batch needs (one to write, two to review).

After the last assessment, a full backlog is handled as the next section says, and the other two and held documents wait as described below.

`packages/repository-knowledge-runtime/src/normalization-failed-turn.ts` handles a generation or review that fails while assessments remain. A failure that would stop the obligation or be retried in place ends only the turn, with `turn_failed` and its cause in the proof. The failed documents come after every other ready one, and after three failed turns at the same bytes they wait for the last assessment. Failures that wait for someone, need a recovery, or found changed sources keep their own handling. A failed apply stops the stage at any time.

## Pace

Under `store` authority a rewrite becomes a proposal that an agent applies. `packages/repository-knowledge-runtime/src/normalization-backlog.ts` counts the pending normalization proposals whose present content no session was shown, and names the limit, 20 ([ADR-1161](../../../../../../decisions/knowledge/semantics/normalization/1161-pace-normalization-by-the-proposals-agents-have-not-seen.md)). Generation asks for the count before any call. At the limit:

- While assessments remain, the turn is skipped and assessment goes on.
- After the last assessment, `packages/repository-knowledge-runtime/src/normalization-pacing.ts` passes the documents by. Every stage behind normalization runs, and the obligation then waits with `knowledge_normalization_backlog_full`. Below the limit, `lifecycle_verification` returns to `normalization_generation` with `normalization_resumed` in the proof.

Stale documents, canonical integration, instruction bridges, and missing back links never wait for this limit. Proposals already made are kept.

A rewrite with the same words in the same order under the same headings makes no proposal: `packages/repository-knowledge/src/markdown-same-wording.ts` compares them, and the document's own bytes count as its normalized form.

## Choosing a batch

`packages/repository-knowledge-runtime/src/normalization-pending.ts` decides what normalization may work on, for generation and apply alike. Owner rule documents and skill files are never pending: `packages/repository-knowledge/src/normalization-protected-paths.ts` names them, and harvest refuses them by the same rule ([ADR-1029](../../../../../../decisions/knowledge/semantics/normalization/1029-never-normalize-a-document-the-store-harvest-refuses.md)). Documents never rejected at their current bytes come first. Rejected ones then regenerate one at a time, at most three generations per content hash, and are parked after that ([ADR-0479](../../../../../../decisions/knowledge/semantics/0479-park-rejected-semantic-candidates-and-settle-opaque-assets-by-the-delegation-suite.md)). `packages/repository-knowledge-runtime/src/parked-source-record.ts` defines the record of a parked document. Within each group, the documents that the most commits of the last 7 days changed come first (`packages/repository-knowledge-runtime/src/recently-changed-documents.ts`; Lervo's own commits do not count). Equal ones start after `normalizationCursor` and wrap around, and the document at the cursor comes last. When Git does not answer, only the cursor decides, and the batch records `recentChangesRead: false`.

A document another writer holds is left out while any other is free. `packages/repository-knowledge-runtime/src/convergence-path-hold.ts` reads the holds through the same rule that would refuse the claim, and the obligation's own assignments do not count. The generation proof names the held documents and their holders in `heldPaths`. When every document is held after the last assessment, the choice ignores the holds and apply waits for the holder.

## Answers the contract refuses

Lervo checks what the provider wrote before it becomes a candidate. When the provider was asked for one document and the check refuses the answer, `packages/repository-knowledge/src/document-normalization-answer-refusal.ts` names the document and its bytes, and `packages/repository-knowledge-runtime/src/normalization-answer-settlement.ts` counts one refused generation with the reason ([ADR-0952](../../../../../../decisions/knowledge/semantics/normalization/0952-go-on-past-a-document-whose-answers-the-contract-refuses.md)). Generation goes on with `answer_refused` in the proof. A call that failed, timed out, or never reached the provider is not a refused answer: it ends the turn while assessments remain, and stops the stage after that.

`packages/repository-knowledge-runtime/src/answer-refusal.ts` binds the refusal to the evaluation contract that made it, because the check itself can be wrong. The rules under "Refusals by the repository's verification" about the shared limit, another contract, and readmission hold for it too. A document parked with refused answers and no verification refusal shows `answer_refused`.

## Settling a batch at apply

`packages/repository-knowledge-runtime/src/normalization-apply-settlement.ts` decides how a batch leaves apply without being applied. `packages/repository-knowledge-runtime/src/normalization-rejection.ts` counts the rejections.

| What happened                                                                                  | Result                                                                                                                | Cursor         |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------- |
| The rewrite broke links                                                                        | The documents that wrote them count one rejection; generation goes on                                                 | Past the batch |
| Verification failed, and passes on the rolled-back bytes                                       | Every document of the batch counts one verification refusal with the failed command as its reason; generation goes on | Past the batch |
| Verification failed, and fails on the rolled-back bytes too                                    | The stage stops with `knowledge_verification_failed`; no document is charged                                          | Unchanged      |
| Verification failed, and the second run could not finish                                       | The stage stops with the second run's failure; no document is charged                                                 | Unchanged      |
| A path the batch writes is held while assessments remain                                       | The batch is left before any claim, with `batch_held` and the holders in the proof; assessment goes on                | Unchanged      |
| The candidate is stale past its bound while assessments remain                                 | The batch is left with `stale_candidate_left` in the proof; assessment goes on                                        | Past the batch |
| A path the batch writes and one of its source documents are held, and another document is free | The batch is left before any claim, with `batch_held` and the holders in the proof; generation goes on                | Unchanged      |
| A path the batch writes is held otherwise                                                      | The claim is refused with `assignment_path_conflict` and the stage waits for the holder                               | Unchanged      |

## Refusals by the repository's verification

A suite that passes without the batch shows that the failure needs the batch. It does not show why: the rewrite can be bad, or Lervo can have applied a good one badly. `packages/repository-knowledge-runtime/src/verification-refusal.ts` therefore binds each refusal to the evaluation contract that made it and to the failed command.

- Refusals and review rejections share the limit of three generations. A document parked with a refusal shows `verification_failed` and the failed command.
- Under another evaluation contract a refusal no longer counts. `packages/repository-knowledge-runtime/src/normalization-readmission.ts` then returns the obligation from `lifecycle_verification` to `normalization_generation`, once per contract, with `refusal_parking_reopened` in the proof.
- Review rejections still count under new logic.

## Progress across obligations

When discovery supersedes an obligation, `packages/repository-knowledge-runtime/src/convergence-progress-carry.ts` hands the successor the normalization cursor and every rejection whose document keeps the rejected bytes. A changed document starts without its earlier rejections. A verification or answer refusal carries only under the logic that made it. An approval does not carry.

The documents of a finished batch do carry while their bytes, the policy, and the delegation stay the same, except those its review rejected ([ADR-0992](../../../../../../decisions/knowledge/semantics/normalization/0992-let-the-next-obligation-review-a-finished-batch.md)). `packages/repository-knowledge-runtime/src/normalization-batch-carry.ts` gives them the first turn of the successor, before its first assessment, with `turn_given_to_carried_batch` in the proof. A successor with nothing left to assess keeps the ordinary order, so that its canonical stages leave their receipts. Their accepted answers come from the cache, and the batch is reviewed as a new one. The turn is spent once a generation ran; an obligation that never reached it passes it on. After three obligations in a row took one batch over, its documents wait for an ordinary turn.
