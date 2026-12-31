# ADR-1164: Begin only a document question that its turns can finish

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0791](../0791-carry-answered-freshness-pages-across-days.md) (decision 1: a paged finding is admitted whatever its page count), [ADR-1134](1134-ask-about-a-large-folder-by-the-list-of-its-changes.md) (decision 10: what gives the slot to a smaller question)
Related: [ADR-1070](../1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md), [ADR-1125](1125-ask-every-waiting-suspicion-of-a-document-in-one-question.md), [ADR-0756](../0756-estimate-a-freshness-review-call-by-its-measured-cost.md)

## Context

A question that is too large for one request goes over pages, and a page can hold one part of the document with one piece of one change. So the number of pages grows with the parts times the changes. ADR-1125 joins every waiting suspicion of a document into one question, and decision 12 of ADR-1134 tries smaller parts, which made questions fit that no split had fitted before. Nothing bounded how many pages came out.

On 2026-12-31 the split of `main` gave the kept bundle of a conversation document with 31 changed files 378 requests, 6.9 MB in all. At the 0.610 to 1.131 tokens a byte of ADR-0756 that is 4.2 to 7.8 million tokens, 28 to 52 days of the whole budget. The version installed that day could not split it and asked nothing.

A question that was begun goes first each day, and leaves the waiting documents two of the day's five requests. Its answers count for one bundle, so a change of one of its files drops them all. A question of 378 requests would therefore take most of every day and probably never end.

## Decision

1. **A question is begun only when its document's turns can finish it.** A turn is what ADR-1070 lets a document spend in a day while others wait: 3 requests of 30,000 tokens with the default policy.
2. **A question about several reasons may take two turns, 6 requests.** One that needs more is not sent. The question about fewer reasons that ADR-1134 asks in place of one given up takes its slot, in the same cycle, and is asked, answered, and closed by itself. The reasons left out stay open for the document's next turn, which comes after the documents that wait.
3. **A question about one reason may take seven turns, 21 requests.** Nothing smaller can be asked in its place, and leaving it out would hide a document that may be stale. The other documents keep their two requests of each day meanwhile.
4. **One that needs still more is not begun, and says so.** Its reason is `freshness_question_over_turns`. It stays open, and `lervo knowledge freshness status` counts it.

`packages/repository-knowledge-runtime/src/freshness-turns.ts` owns the two bounds, and `packages/repository-knowledge-runtime/src/freshness-candidate-request.ts` holds the request back. No document, folder, or file is named by the rule, and no text is cut to make a question fit.

## States, privacy, and failure meaning

`freshness_question_over_turns` is an additive reason of an evidence recovery. It carries no path. It means that whole evidence was read and the question was not sent, and it asks nothing of the owner. A smaller question that takes its place marks it `narrowed`, as for the other reasons. An older version shows the reason as it stands and may ask the question over all its pages again.

## Measurement

The same kept evidence, split by the product's own code before and after. No provider was called.

| Evidence                                                   | One question before | Questions after | Requests after | Request bytes, before and after |
| ---------------------------------------------------------- | ------------------- | --------------- | -------------- | ------------------------------- |
| Conversation document, 31 changed files (2026-12-31)       | 378 requests        | 13              | 40             | 6,877,645 and 717,864           |
| Verification document, 7 reasons (2026-12-30)              | 82 requests         | 4               | 24             | 1,586,564 and 435,451           |
| CLI bundle document, 9 reasons (2026-12-30)                | 13 requests         | 2               | 5              | 252,122 and 93,056              |
| Verification document, 18 of 20 changed files (2026-12-31) | not split           | 15              | 69             | none and 1,277,830              |

Fewer reasons need fewer lines of the document, so the parts shrink with the changes. In the second row, two of the four questions are about one reason and need 7 and 11 requests. In the last row the other two files changed by more than one question may hold, and their reasons stay open as before. For the two rows of 2026-12-31 the halves were made from the kept bundle, for the others by building the evidence anew.

## Alternatives rejected

- **One bound of two turns for every question.** Two reasons of the verification document would never be asked.
- **One bound of seven turns.** The conversation document would go on in questions of up to 21 requests, each of which repeats more lines and loses more answers when a file changes.
- **A bound on the tokens of all pages.** The estimate of a page is made to be too high, and a day is paid out in whole requests.
- **Leave the document out, or cut its text.** Either lowers the count without judging the document.

## Limits

- The questions after the split still cost tokens. At the rates of ADR-0756 the 40 requests are 0.44 to 0.81 million, so the conversation document needs many turns. Each turn now ends with reasons closed.
- Answered pages are still dropped when the bundle changes. How often that happens is not measured.
- What the installed product spends on these documents is unknown until a release holds this change.

## Verification

- `packages/repository-knowledge-runtime/test/freshness-question-turns.test.ts`: the bounds of several policies; a document with 8 changes is asked in questions of at most 6 requests until every change is answered; one change that needs more goes on over days and closes; one that needs more than a week is not begun, its reason is in the status, and another document is asked in the same cycle. Without the bound, the scene of 8 changes and the last one fail.
- `packages/repository-knowledge-runtime/test/freshness-page-carry.test.ts`: pages carried over days that other documents have mostly spent.
