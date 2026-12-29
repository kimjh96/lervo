# ADR-1119: Give a repeated document question the change and the reviewer's reason

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-0716](../0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (which change a suspicion's evidence carries), [ADR-0561](../../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md) (the disagreement evidence of a no-change answer), [ADR-0604](../../../semantics/0604-share-one-review-contract-per-candidate-and-cache-only-accepted-answers.md) (what the no-change review receives and keeps)
Related: [ADR-1117](1117-read-the-views-settled-answers-from-its-checkouts-history.md), [ADR-1070](../1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md)

## Context

When the background answers that a document needs no change, an independent review must agree. If it does not, the question is asked once more with the disagreement as evidence, and later again after a hold that doubles from one day to 16.

From 2026-12-27 to 2026-12-29, 7 of the 10 questions in `argo` ended in such a disagreement. They were about 3 documents, took 91,987 tokens, and settled nothing. Reading the documents against the repository showed that the rejected answers were right. Two causes were found in the code and the stored evidence:

- **The question did not carry the change.** All 7 were raised because a summary document that the document links had changed. Of all the reasons that name a path, only this one was missing from the list of changed paths. The evidence held the first 10 lines of the linked document and no diff, and still said that its coverage was `ready`. All 10 stored questions of this kind were like that. The reviewer refused to agree on such evidence, and rightly so.
- **The reviewer's reason was thrown away.** The review answers with its verdict and an explanation, and the parser kept only the verdict. The next question said that a reviewer had disagreed and listed nothing. The specification already promised the reason.

The same evidence went to the same reviewer again, so the next answer could hardly differ.

## Decision

1. **A suspicion's evidence carries the linked summary document that changed**, as it carries a changed source path. The diff goes through the same bounds, pages, and coverage. The finding becomes a new one, so a question held under the old evidence is asked again.
2. **A rejected no-change answer keeps the reviewer's reason** in the candidate's additive field `reviewDisagreement`.
3. **The next question carries that reason** as an item of `regeneration` without a replacement, and the instruction tells the generator what such an item means.
4. **The next review does not receive `regeneration`.** It judges the document from the same evidence by itself. A reviewer that reads an earlier verdict is no longer independent of it.
5. **The reason is shown.** `lervo knowledge freshness review <candidate-id>` prints it for the whole answer and for each contested replacement.
6. **The hold after a repeated disagreement stays.** Nothing is closed because it was asked often. In `lervo`, `flemo`, and `shiflo`, three stale documents were corrected only at the second or third asking.

So a question is asked again only with something the last one did not have: the reason of the review, a new change, or the end of its hold.

## States, privacy, and failure meaning

`reviewDisagreement` is prose about a document, at most 1,024 characters. It stays in the private candidate state and in the evidence bundle of the next question. No event carries it. It is absent when the review agreed, was unavailable, or ran in an older version; the item list is then empty, as before. An older version ignores the field.

## Alternatives rejected

- **Stop asking after two disagreements.** It would hide the stale documents that were found at the third asking.
- **Show the reviewer the earlier reason too.** It could settle more questions, but by agreeing with itself.
- **Send the whole linked document.** The diff says what changed and is smaller. A linked document can be long.

## Limits

- One question about a linked document costs more: 24,299 tokens for the answer and its review instead of 14,995 in the replay below. The 3 documents in `argo` would cost about 73,000 tokens once, instead of the 91,987 already spent on them.
- An answer and its review can still disagree when the change alone does not decide the matter. The hold then applies.
- The replay asked the real provider with evidence that a script put together from the stored bundles and the repository's own diff. How many repeated questions and tokens this saves in a day is not known until it is counted on an installed build.
- Reasons that were thrown away before this decision cannot be restored.

## Verification

- `packages/repository-knowledge-runtime/test/freshness-repeated-question.test.ts`: the question about a linked document carries its diff; the reason reaches the next answer, neither the next review nor an event; an accepted answer keeps none. Each of the four changes was taken out once, and a test failed each time.
- `apps/cli/test/document-freshness-command.test.ts`: the reasons in the review command.
- Replay on 2026-12-30 with the provider the background uses, on the 3 documents of `argo`, each asked twice:

| Document and evidence                 | Answer: no change | Answer: edit | Review agrees | Review refuses |
| ------------------------------------- | ----------------: | -----------: | ------------: | -------------: |
| Right document, old evidence          |            6 of 6 |            0 |             0 |         6 of 6 |
| Right document, with the change       |            6 of 6 |            0 |        6 of 6 |              0 |
| Statement made wrong, old evidence    |            5 of 6 |            0 |             0 |         6 of 6 |
| Statement made wrong, with the change |                 0 |       6 of 6 |             0 |         6 of 6 |

The sixth answer of the third row was `needs_owner_input`. A stale statement is therefore found more often than before, not less.

- Replay of two rejected answers in `flemo`, each asked 3 times. Without the reason, one document got 3 edits and the other 3 no-change answers. With a reviewer's reason, both got 3 edits.
