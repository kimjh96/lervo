# ADR-0952: Go on past a document whose answers the contract refuses

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0479](../0479-park-rejected-semantic-candidates-and-settle-opaque-assets-by-the-delegation-suite.md) (an answer that the contract refuses also counts as a rejected generation), [ADR-0920](../0920-let-normalization-pass-a-batch-it-cannot-apply.md) (new logic also readmits documents whose answers it refused)
Amended by: [ADR-0958](0958-take-turns-between-canonical-assessment-and-normalization.md) (while assessments remain, a call that failed or timed out ends the turn instead of stopping the stage)
Related: [ADR-0485](../0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md), [ADR-0604](../0604-share-one-review-contract-per-candidate-and-cache-only-accepted-answers.md), [ADR-0752](../../maintenance/admission/0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md)

## Context

In one repository on the owner's Mac, normalization applied nothing in the day before 2026-12-24T23:45Z, and 72 documents stayed pending. Every one of its last six generations stopped with `knowledge_compile_failed`.

One document explained it. It shows a TOML table header, `[[confirmed]]`, as inline code. Lervo asked for wiki links to become portable links and then looked for double brackets in the answer. That check removed fenced code but not inline code, so it took the example for a wiki link and refused an answer that kept it.

Two defects met:

- The check read code as a link.
- A refused answer stopped the whole stage. ADR-0479 and ADR-0920 count what a reviewer or the repository's verification rejects, but an answer that Lervo's own contract refuses never became a candidate, so nothing counted it. The next attempt chose the same document again.

The second defect remains for any document that a provider cannot answer within the contract.

## Decision

1. **Code holds no wiki link.** One reader decides whether a document holds a wiki link, for the request, for the answer, and for the check before apply. It reads Markdown structure, so inline, fenced, and indented code are all left out.
2. **A refused answer counts against its document.** When the provider was asked for one document and the contract refuses the answer, generation records one refused generation with the reason and goes on. A refused answer for several documents is first asked again one document at a time, as before, so the refusal always names one document. Documents never refused come first. The refused one regenerates alone with the reason and is parked after three rejections and refusals together.
3. **A refusal lasts only as long as the logic that made it.** The contract can refuse a good answer, as it did here. The refusal is counted apart from review rejections and names the evaluation contract of ADR-0485. Under another contract it no longer counts, and a document parked with it returns to generation once per contract, as in ADR-0920.
4. **The status says that Lervo refused the answers.** Such a document shows `answer_refused`. When verification also refused it, `verification_failed` and its command are shown.

A call that failed, timed out, or never reached the provider is not a refused answer. It stops the stage as before. No check, limit, or attempt count is loosened, except that code no longer counts as a link.

The rules live in these files:

- Reading wiki links: `packages/repository-knowledge/src/document-markdown-fragments.ts`
- Naming the refused document: `packages/repository-knowledge/src/document-normalization-answer-refusal.ts`
- Going on after a refusal: `packages/repository-knowledge-runtime/src/normalization-answer-settlement.ts`, called by `packages/repository-knowledge-runtime/src/normalization-generation.ts`
- Counting and parking: `packages/repository-knowledge-runtime/src/normalization-rejection.ts` and `packages/repository-knowledge-runtime/src/parked-source-record.ts`
- Which logic refused: `packages/repository-knowledge-runtime/src/answer-refusal.ts`
- Trying again under new logic: `packages/repository-knowledge-runtime/src/normalization-readmission.ts`

## States, privacy, and failure meaning

No event type, state, or failure code is added. A source in a `knowledge_sources_parked` status gains the `reason` value `answer_refused`: Lervo's answer contract refused at least one of the document's counted generations, and the repository's verification refused none.

The private stage proofs change as follows:

| Stage                      | Status                     | Content                                                                                                                               |
| -------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `normalization_generation` | `answer_refused`           | The path, the content hash, and what the contract refused. The answer itself is not kept                                              |
| `lifecycle_verification`   | `refusal_parking_reopened` | The path, content hash, and refusal of each document that new logic readmits. It replaces `verification_parking_reopened` of ADR-0920 |

## Consequences

- One document that cannot be answered costs three generations per evaluation contract, not every generation of the repository.
- The accepted answers of its batch neighbors are read from the cache when they are generated again.
- The evaluation contract changes with every release, so a document that no answer can satisfy is tried three more times per release.
- An older release cannot read a parked entry with this reason. It leaves the entry out and tries the document again.

## Verification

- `packages/repository-knowledge/test/document-normalization-answer-refusal.test.ts`: double brackets in inline, fenced, nested, and indented code pass. A wiki link beside code is refused, and the refusal names the document and its bytes, also when it was first asked for with another document.
- `packages/repository-knowledge-runtime/test/normalization-rejection.test.ts`: refused answers count together with review rejections, and only they end with the logic that made them.
- `packages/repository-knowledge-runtime/test/normalization-readmission.test.ts`: through the real worker, a refused document is tried three times and parked while the others are applied, the same logic does not try again, and new logic applies it without an edit.
- On the owner's Mac, after the release is installed: one day's applied documents in the repository above. Not measured yet.
