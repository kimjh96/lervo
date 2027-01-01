# ADR-1164: Begin only a document question that its turns can finish

Status: `accepted`
Decision date: 2026-12-31
Amended by: [ADR-1218](1218-ask-about-a-large-file-by-its-lines-nearest-to-the-document.md) (decision 5)
Amends: [ADR-0791](../0791-carry-answered-freshness-pages-across-days.md) (decision 1: a paged finding is admitted whatever its page count), [ADR-1134](1134-ask-about-a-large-folder-by-the-list-of-its-changes.md) (decision 9: a question is divided by its reasons; decision 10: what gives the slot to a smaller question), [ADR-1125](1125-ask-every-waiting-suspicion-of-a-document-in-one-question.md) (decision 8: at most 16 given-up questions), [ADR-0780](../0780-page-a-freshness-request-by-the-documents-sections.md) (a finding of any page count is asked over several days)
Related: [ADR-1070](../1070-give-every-suspect-document-its-turn-and-bind-a-judgment-only-to-what-it-read.md), [ADR-0791](../0791-carry-answered-freshness-pages-across-days.md), [ADR-0756](../0756-estimate-a-freshness-review-call-by-its-measured-cost.md)

## Context

A question that is too large for one request goes over pages, and a page can hold one part of the document with one piece of one change. So the number of pages grows with the parts times the changes. ADR-1125 joins every waiting suspicion of a document into one question, and decision 12 of ADR-1134 tries smaller parts, which made questions fit that no split had fitted before. Nothing bounded how many pages came out.

On 2026-12-31 the split of `main` gave the kept bundle of a conversation document with 31 changed files 378 requests, 6.9 MB in all. At the 0.610 to 1.131 tokens a byte of ADR-0756 that is 4.2 to 7.8 million tokens, 28 to 52 days of the whole budget. The version installed that day could not split it and asked nothing.

A question that was begun goes first each day, and leaves the waiting documents two of the day's five requests. Its answers count for one bundle, so a change of one of its files drops them all. A question of 378 requests would therefore take most of every day and probably never end.

## Decision

1. **A question is begun only when its document's turns can finish it.** A turn is what ADR-1070 lets a document spend in a day while others wait: 3 requests of 30,000 tokens with the default policy.
2. **A question divides by the evidence its reasons bring, not by their number.** Five lines that name one changed file are five reasons and one part: apart, each would carry the whole change again, and one answer closes them all, because an answer does not know lines. Two changed files, or two linked documents, are two parts. The reasons that ask nothing (`target_amended`) are one more part, because the question can be asked without them.
3. **A question of several parts may take two turns, 6 requests.** One that needs more is not sent. The question over fewer parts that ADR-1134 asks in place of one given up takes its slot, in the same cycle, and is asked, answered, and closed by itself. What is left out stays open for the document's next turn, which comes after the documents that wait.
4. **The reasons that ask nothing are left out first.** They bring the documents they name into every request, and any answer closes them. The recovery key holds the number of parts, because the question without them has the same changes and would be taken for the one given up.
5. **A question of one part may take seven turns, 21 requests.** Nothing smaller can be asked in its place, and leaving it out would hide a document that may be stale. The other documents keep their two requests of each day meanwhile.
6. **Any number of parts that cannot be asked holds back no other.** When one part alone was given up, every part given up alone is left out, and the rest is divided. Before, an observation went past at most 16 given-up questions, and three large changes before twelve small ones used them up in each cycle.
7. **The answered pages of a smaller question are kept for the next day.** Only those of the question it replaced were looked for, so its first day was asked again.
8. **One that needs still more is not begun, and says so.** Its reason is `freshness_question_over_turns`. It stays open, and `lervo knowledge freshness status` counts it.

`packages/repository-knowledge-runtime/src/freshness-turns.ts` owns the two bounds, `packages/repository-knowledge/src/document-freshness-askable-question.ts` the parts and which of them are asked, and `packages/repository-knowledge-runtime/src/freshness-candidate-request.ts` holds the request back. No document, folder, or file is named by the rule, and no text is cut to make a question fit.

## States, privacy, and failure meaning

`freshness_question_over_turns` is an additive reason of an evidence recovery. It carries no path. It means that whole evidence was read and the question was not sent, and it asks nothing of the owner. A smaller question that takes its place marks it `narrowed`, as for the other reasons. An older version shows the reason as it stands and may ask the question over all its pages again.

## Measurement

The same kept evidence, split by the product's own code before and after. No provider was called.

| Evidence                                                   | One question before | Questions after | Requests after | Request bytes, before and after |
| ---------------------------------------------------------- | ------------------- | --------------- | -------------- | ------------------------------- |
| All 83 findings of 2026-12-30 that could be sent whole     | 604 requests        | 90              | 188            | 11,309,470 and 3,217,199        |
| The other 9 findings of that day                           | not sent            | 29              | 61             | none and 1,050,433              |
| Conversation document, 31 changed files (2026-12-31)       | 378 requests        | 13              | 40             | 6,877,645 and 717,864           |
| Verification document, 18 of 20 changed files (2026-12-31) | not split           | 15              | 69             | none and 1,277,830              |

For the first two rows the evidence of all 92 findings was built anew, whole and in parts. In the first row 14 documents had 503 of the 604 requests. The largest had 82, and is now asked in questions of 1, 7, and 11 requests, the last two of one part each. Of the second row, 8 documents have a question now. One has none: each of its 8 changes is too large for a request beside the document. In 3 others 5 changes stay out, because their file may not be read or their evidence is cut. For the last two rows the halves were made from the kept bundle, and in the last one two files changed by more than one question may hold.

The amendments weighed most. A document with one changed file and five amendments needed 28 requests, and 2 without them; another 24, and 5. Fewer reasons also need fewer lines of the document, so its parts shrink with the changes.

## Alternatives rejected

- **Count the reasons.** The first version did. A document that names one changed file on five lines got the bound of a question that can be made smaller, no smaller one was found, and it was never asked. In the bundles of `lervo` 204 of 282 queued documents name one target on several lines, settled ones perhaps among them.
- **One bound of two turns for every question.** Two reasons of the verification document would never be asked.
- **One bound of seven turns.** The conversation document would go on in questions of up to 21 requests, each of which repeats more lines and loses more answers when a file changes.
- **A bound on the tokens of all pages.** The estimate of a page is made to be too high, and a day is paid out in whole requests.
- **Leave the document out, or cut its text.** Either lowers the count without judging the document.

## Limits

- The questions after the split still cost tokens. At the rates of ADR-0756 the 40 requests are 0.44 to 0.81 million, so the conversation document needs many turns. Each turn now ends with reasons closed.
- A question asked without its amendments does not show them, and its answer closes them, as every answer did. A statement that only an amendment makes false is left to the author of the amendment, whom the notice reaches (ADR-0716).
- To find the parts that cannot be asked, each is looked up alone, one Git call of about 22 ms, and only when one was already given up alone.
- Answered pages are still dropped when the bundle changes. How often that happens is not measured.
- What the installed product spends on these documents is unknown until a release holds this change.

## Verification

- `packages/repository-knowledge-runtime/test/freshness-question-turns.test.ts`: the bounds of several policies; a document with 8 changes is asked in questions of at most 6 requests until every change is answered; one change that five lines name needs more, goes on over days, and closes; a smaller question that takes several days asks each page once; amendments that make a question too large are left out; six changes that no request holds keep none of twelve others back; one that needs more than a week is not begun, its reason is in the status, and another document is asked in the same cycle.
- `packages/repository-knowledge/test/document-freshness-askable-question.test.ts`: the parts of each kind of reason, and which are asked in which order.
- `packages/repository-knowledge-runtime/test/freshness-page-carry.test.ts`: pages carried over days that other documents have mostly spent.
