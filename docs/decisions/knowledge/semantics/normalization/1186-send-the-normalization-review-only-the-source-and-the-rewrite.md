# ADR-1186: Send the normalization review only the source and the rewrite

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0486](../0486-regenerate-stale-semantic-candidates-and-reuse-repository-observation.md) (a normalization review binds no context, so none can go stale), [ADR-0490](../0490-regenerate-stale-semantic-candidates-before-the-pre-stage-check.md) (only a canonical review is prepared again)
Related: [ADR-0604](../0604-share-one-review-contract-per-candidate-and-cache-only-accepted-answers.md) (the review contract), [ADR-1161](1161-pace-normalization-by-the-proposals-agents-have-not-seen.md) (how many reviews run)
Amended by: [ADR-1200](1200-ask-about-the-words-a-rewrite-drops.md) (a second question about the words an approved rewrite dropped)

## Context

The normalization review asks one question: does the rewrite keep what its source says? Lervo sent it the context of a canonical review as well: every instruction that applies to the paths, and up to 20 related documents.

From 2026-12-24 to 2026-12-30 the `lervo` repository ran 98 of these reviews, with 13,279,460 input tokens. Bytes were counted in the stored calls, and tokens are estimated from them:

| Part of the input                                                   | Share |
| ------------------------------------------------------------------- | ----- |
| Related documents                                                   | 61%   |
| Owner rules                                                         | 16%   |
| `AGENTS.md`                                                         | 2%    |
| Sources, rewrites, prompt, answer schema, and the call's fixed part | 21%   |

Nari planted one wrong change in each of 10 rewrites and left 5 as they were. With the context the review caught 10 of 10 and wrongly rejected 0 of 5, for 630,378 input tokens. Without it, the result was the same for 112,407.

## Decision

1. **The review receives the sources, the rewrites, the prompt, and the answer schema.** It receives no instruction and no related document. The prompt no longer names instructions.
2. **A changed document no longer regenerates a normalization.** The review binds no context, so `review_context_stale` cannot come from it, and the way back from `normalization_review` to `normalization_generation` is gone. A changed source still stops the review and the apply, as before.
3. **Context that an earlier release stored is ignored.** An obligation in progress can hold `normalizationReview.context`. Its approval says that the rewrite keeps its source, and a change in another document does not touch that.
4. **Other reviews keep their context.** The canonical review and the lifecycle plan review were not measured.

The rule lives in `packages/repository-knowledge-runtime/src/normalization-review-stage.ts`. `packages/repository-knowledge-runtime/src/convergence-source-fence.ts` lists the reviews that bind context, and `packages/repository-knowledge-runtime/src/review-context-regeneration.ts` the one that is made again.

## States, privacy, and failure meaning

No event, state, or failure code is added. The stored review loses its `context` list. The usage record of the call names no document, because none was sent. A review can no longer fail with `review_context_unavailable`, `review_context_load_failed`, or `review_context_limit_exceeded`.

An earlier release reads the new state as a review that bound nothing.

## Consequences

- About 79% of the review's input is gone. For the 98 reviews above that is an estimate of 10.5 million tokens.
- The review cannot notice a rewrite that keeps its source and contradicts an instruction or another document. The prompt never asked for that. The generator, which has its own instructions, and the agent that applies the proposal still can.

## Verification

The final prompt was run with the source code on 2027-01-01, on 15 documents of this repository in 5 batches, three times. Each time 10 rewrites held one planted change and 5 held none. The model was `claude-opus-5-6` at low effort.

| Planted changes                                                                                          | Caught   | Right rewrites rejected |
| -------------------------------------------------------------------------------------------------------- | -------- | ----------------------- |
| Reversed words, a lost condition, a changed number, a replaced reason                                    | 10 of 10 | 0 of 5                  |
| One qualifier, two swapped digits, one file name, a lost limit                                           | 10 of 10 | 0 of 5                  |
| Link targets (5), status, date, and relation lines (4), an altered second copy of a protected region (1) | 10 of 10 | 0 of 5                  |

All 30 reasons name the planted change. The 15 calls took 337,523 input tokens.

A second reviewer then planted 35 other changes, and the review caught 33. It rejected 0 of 18 right rewrites. Together that is 63 of 65 caught and 0 of 33 rejected. Both misses dropped one qualifier. The same rewrites were asked about again, also with the earlier prompt and its context:

| Dropped qualifier                                                 | Caught without context | Caught with context |
| ----------------------------------------------------------------- | ---------------------- | ------------------- |
| ADR-0415: "required exact command syntax" became "command syntax" | 0 of 4                 | 0 of 2              |
| ADR-0612: "were edited by hand" became "were edited"              | 6 of 7                 | 6 of 6              |

The first gap is not from the shorter input. Whether the second one is, these counts cannot tell. The product owner accepted both: nothing shows that the shorter input misses more, and the misses are written here.

Code refuses some changes before any review. On the same 15 documents, `packages/repository-knowledge/src/document-markdown-fragments.ts` found a link target that was gone in 87 of 87 trials, a changed protected region in 15 of 15, and a changed status line in 12 of 15. The 3 it missed write the line as a list item, `- Status:`. It found none of the 30 planted changes, so the review is what catches those.

- `packages/repository-knowledge-runtime/test/normalization-review-input.test.ts`: through the real worker, the review receives only the batch's sources and rewrites, while the canonical review still receives the instruction.
- `packages/repository-knowledge-runtime/test/review-context-regeneration.test.ts`: a stored context that changed neither stops nor regenerates a normalization.

Limits: the review can approve a rewrite that drops one qualifier. Since ADR-1200 a second question looks for that. The planted changes are not a sample of real mistakes, so the counts give no rate for them. Apart from the two misses, each rewrite was asked about once. All documents are from this repository. The installed product, and the tokens of a week after this release, are not measured yet.
