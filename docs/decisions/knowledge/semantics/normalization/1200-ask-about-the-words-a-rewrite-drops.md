# ADR-1200: Ask about the words a rewrite drops

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1186](1186-send-the-normalization-review-only-the-source-and-the-rewrite.md) (an approved rewrite is read a second time for its dropped words)
Related: [ADR-0479](../0479-park-rejected-semantic-candidates-and-settle-opaque-assets-by-the-delegation-suite.md) (a rejected document is written again with the reasons), [ADR-0752](../../maintenance/admission/0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md) (calls outside the turn's quantum), [ADR-0604](../0604-share-one-review-contract-per-candidate-and-cache-only-accepted-answers.md) (one contract for the request and the parser)

## Context

The normalization review approved rewrites that dropped a word that narrows a statement. ADR-0415 says "required exact command syntax". With "exact" gone, the review approved in 6 of 6 runs (ADR-1186). It had noticed the missing word and wrote that it was immaterial.

The reviewer is asked for an approval, and a small loss does not seem to forbid one. Naming more kinds of words in the prompt would only cover the cases already seen.

Three forms were compared on 15 documents with 73 planted losses. A model that saw neither the review nor the methods chose the places.

| Form                                                                                  | Losses caught | Right rewrites rejected |
| ------------------------------------------------------------------------------------- | ------------- | ----------------------- |
| The review as it was                                                                  | 60 of 73      | 0 of 17                 |
| The review, which also answers for each dropped word what was lost                    | 58 of 73      | 0 of 17                 |
| The review, which also describes a case where source and rewrite differ               | 59 of 73      | 2 of 17                 |
| A separate question about the dropped words alone, which asks for no approval         | 67–68 of 73   | 4–5 of 17               |
| That question, then a third one: does the difference mislead a reader of the rewrite? | 50–53 of 73   | 0 of 17                 |

The separate question finds more, and it also names differences that change nothing for a reader. Another agent read 12 such differences from documents already on `main` and 4 from right rewrites, mixed with 24 other passages, without knowing the answers: 0 were a loss, 10 were small, and 6 were said elsewhere. Weighing each difference with a third question loses most of the gain.

Writing the document again settles such a difference. All 12 documents with one were written again with the difference as the reason. The question then found 0 differences, and the review approved 12 of 12.

## Decision

1. **Code finds the places.** It counts the words of the source and of the rewrite and marks each place where the source uses a word more often. It holds no list of words, so it says where to look and never whether something was lost.
2. **A second question reads those places.** For every document the review approved, the marked passages and the rewrite go to the reviewer's provider in one call. It says for each passage what the rewrite leaves open, wider, or unsaid. It is told neither about an approval nor to weigh the difference. When no approved document dropped a word, no call is made.
3. **A difference rejects the rewrite.** The document is written again with each passage and difference as a reason, like any rejected document. The other documents of the batch go on.
4. **The last rewrite is not asked about.** A document has at most three generations at the same bytes. The review alone judges the third, so this question never parks a document by itself.
5. **No answer is no approval.** An answer that breaks the contract is asked for once more. When the question cannot be answered, the stage ends with that failure and nothing of the batch is applied. The review's answer is kept and is not asked for again.
6. **The batch keeps two calls for its review.** The delegated ceiling of a batch does not change, so its generation may spend one call less: 6 of 8, which covers 4 documents without a cached answer instead of 5. A delegation that allows fewer than 3 calls can finish no batch and waits with `knowledge_authority_unavailable`.

The rules live in these files:

- Places: `packages/repository-knowledge-runtime/src/normalization-dropped-words.ts`
- Question, answer schema, and parser: `packages/repository-knowledge-runtime/src/normalization-wording-contract.ts`
- Who is asked and what a difference does: `packages/repository-knowledge-runtime/src/normalization-wording-review.ts`, called by `packages/repository-knowledge-runtime/src/normalization-review-stage.ts`
- What the next generation is told: `packages/repository-knowledge-runtime/src/normalization-wording-reasons.ts`
- The second call for a refused answer: `packages/repository-knowledge-runtime/src/normalization-review-answer.ts`
- The calls of a batch: `packages/repository-knowledge-runtime/src/normalization-batch-calls.ts`, used by `packages/repository-knowledge-runtime/src/normalization-batch-selection.ts` and `packages/repository-knowledge-runtime/src/normalization-generation.ts`

## States, privacy, and failure meaning

No event type, state, or failure code is added. The usage record of the new call has the task `normalization_dropped_words`.

The private proof of `normalization_review` gains `wording`: `passages` and `differences` are counts, `lastGenerations` lists the paths that were not asked about because of decision 4, and `usage` is null when no call was made. A decision this question rejected holds `reasons` with the passages and differences. Like the other reasons, they are private stage data.

An earlier release ignores `reasons` and hands the next generation the rationale, which says how many places lost words.

## Consequences

- A call took 8,500 input tokens, 1,100 output tokens, and 12 seconds for three documents. The review of the same documents took 18,400, 3,100, and 24 seconds.
- Some right rewrites are written and reviewed once more: 9 of 61 documents on `main`, and 2 and 6 of 21 in the two runs below. That took 8,300 input and 2,600 output tokens and 18 seconds for a document, and then another review.
- A document that is rejected twice by this question has only the third generation left for the review. Before, it had three for the review.
- The second call runs outside the turn's quantum. While the owner works, admission can refuse it, and the review then ends in a later turn.
- A rewrite can change a meaning without dropping a word, for example by reordering. The question does not see that; the review still has to.

## Verification

The questions were fixed first. Then 21 other documents were taken from rewrites already on `main`, and a model planted 105 losses in them, five in each, one at a time. The product's own code built and parsed the questions. The model was `claude-opus-5-6` at low effort. The review was asked once and the new question twice.

| On the new sample            | Losses caught | Right rewrites rejected at first |
| ---------------------------- | ------------- | -------------------------------- |
| The review alone             | 93 of 105     | 0 of 21                          |
| With the question, first run | 102 of 105    | 2 of 21                          |
| With the question, again     | 105 of 105    | 6 of 21                          |

The three misses of the first run dropped "own", "immutable", and "exact".

- `packages/repository-knowledge-runtime/test/normalization-dropped-words.test.ts`: which places are marked, and that moved words mark none.
- `packages/repository-knowledge-runtime/test/normalization-wording-contract.test.ts`: what is asked, which document a difference belongs to, and the answers that are refused.
- `packages/repository-knowledge-runtime/test/normalization-wording-reasons.test.ts`: what was lost is kept when its passage is long, and differences without room are counted.
- `packages/repository-knowledge-runtime/test/normalization-rejection.test.ts`: which generation is the last one, and that a difference is handed on as the reason.
- `packages/repository-knowledge-runtime/test/normalization-batch-selection.test.ts`: how many documents fit the calls a generation may spend.
- `packages/repository-knowledge-runtime/test/normalization-wording-review.test.ts`: through the real worker, an approved rewrite that dropped words is written again with the reason; the third rewrite is not asked about and is applied; a question without a valid answer applies nothing.

Limits: the planted losses are not a sample of real ones, so the counts give no rate for them. The comparison under Context and the counts on `main` used an earlier form of the code that finds the places. Both forms mark the planted word in the same 71 of 73 cases. All documents are from this repository. Another provider was not measured. The rate of second rewrites and the tokens in the installed product are not measured yet.

On `main`, the 61 rewrites applied until 2026-12-31 dropped words in 166 places. The question found a difference in 12 of them, and the independent reader found no loss in those 12 nor in 24 of the other 154. So nothing was put back.
