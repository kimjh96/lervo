# ADR-0965: Answer a query with documents and their best passages first

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0719](../../knowledge/store/0719-deliver-every-repository-wide-owner-rule-in-full-from-a-set-built-once.md) (what a query prints of the owner rules in an open turn), [exact evidence](../../../specifications/execution/context-quality/runtime-preparation.md#exact-evidence-passages)
Amended by: [ADR-1022](1022-name-the-documents-that-govern-a-file-before-it-is-edited.md) (the documents that name a target file come before the hits)
Related: [ADR-0501](0501-share-context-quality-contracts-across-product-surfaces.md), [ADR-0538](0538-find-governing-context-through-exact-prompt-anchors.md), [ADR-0634](../providers/hooks/0634-remove-the-retrieval-terminal-context-mode.md)

## Context

An agent finds documents by asking `lervo knowledge query`. In 27 breaks where a document that decided the matter existed and was not read, 26 came at a moment that changed no file: a report, an approval, a wait (`pli_84280ba9`).

The answer itself hid what it found. 23 of these breaks, in the `lervo` and `axli` repositories, were replayed with agents. The 222 different queries they wrote were asked again:

- The fitting document was among the 20 recommendations in 164 (74%), in the first 3 in 79.
- Some text of it was shown in 39 (18%).
- An answer was about 90 KB, and 85 KB of that was owner rules the session's hooks had already delivered.
- The text shown was chosen document by document, in rank order. Sections that had to stay together filled the room, so most documents had none.

Agents read the start of an answer. Of about 250 queries agents ran, 120 were cut with `head -40` and 73 with `head -30`. In a trial, telling the agent in other words when to ask did not lower the breaks, and the fitting document was opened in 0 of its 184 runs with the breaks replayed as they were.

## Decision

**Order.** The text answer gives the count, what the knowledge could not cover, the recommended documents, their best passages, then what was not searched or not shown, and the owner rules last.

**A passage** is one whole block of a document: a paragraph, a list item, a table, a quotation, or a code block, with the headings above it. It is never cut. The product's search engine ranks the passages of all recommended documents together, each by its own words, so a document ranked tenth can give the first passage. Passages are taken in that order while they fit in 20 KiB, counted as they are printed: with the path, the headings, and the line marks.

One search holds a bounded number of passages. A document whose passages do not fit in it with those of the others is named as not ranked, never as one with no passage among the best.

**What a passage leaves out is said.** Until now, sections with conditions and exceptions stayed with the section they belong to. A passage can miss an exception that stands elsewhere in its document. The line above the passages says that the rest is not shown, and to open the document before answering, deciding, or writing by it.

**Owner rules.** In an open turn the hooks deliver each rule in full (ADR-0719), so the answer gives their count and the command that prints one in full, `lervo knowledge rules show <rule-id>`. Outside a turn nothing else delivers them, and the answer still holds each one in full. `--json` holds them in both cases.

**Size.** Claude Code shows 30,000 characters of a tool's output. A longer one goes to a file, and the agent sees a short preview. In an open turn the answer is kept under that:

- The passages are bounded as printed. When only their own text was counted, items under long headings gave 73,655 characters.
- A title in the list is cut at 200 characters, with a mark.
- Paths and the notes on what was not searched have no bound of their own, so this is measured, not guaranteed.

## Measured

On a build of this change in the `lervo` repository, not on an installed release:

| Measure                                                | Before          | After           |
| ------------------------------------------------------ | --------------- | --------------- |
| Deciding passage in the first 30 lines, of 222 queries | 0               | 22              |
| Deciding passage in the first 40 lines                 | 0               | 26              |
| Deciding passage anywhere in the answer                | 24              | 45              |
| Whole command, 30 queries, p50 / p95                   | 1.84 s / 4.01 s | 2.06 s / 4.21 s |
| Longest answer in an open turn, 60 queries             | not measured    | 27,095 chars    |

The deciding passage is an estimate: the paragraph of the fitting document that shares the most rare words with what the agent broke. Counting the passages as printed came after these rows were measured, with the same estimate on the same 222 queries:

| Passages take                             | Lines 1 to 30 | Lines 1 to 40 | Anywhere | List and passages, p50 / longest |
| ----------------------------------------- | ------------- | ------------- | -------- | -------------------------------- |
| 12 KiB of their own text (the rows above) | 22            | 26            | 45       | 19,699 / 26,783 chars            |
| 12 KiB as printed                         | 22            | 26            | 38       | longest 16,122 chars             |
| 20 KiB as printed (chosen)                | 22            | 26            | 54       | 23,172 / 24,286 chars            |
| 24 KiB as printed                         | 22            | 26            | 59       | longest 28,289 chars             |

24 KiB leaves too little of the 30,000 for the rest of the answer. In 20 of these queries, the whole answer of the built change was at most 26,054 characters. Items under headings of 300 and 600 characters gave 39,455 and 73,655 characters before the rules, and now give 25,697 and 25,313.

The first three rows of the first table were computed from the ranking built here and the document lists the installed release gave.

Ranking the passages takes 42 ms at p50 and 60 ms at p95. The command is about 0.2 s slower, which is accepted because the answer now carries the text the agent asked for. Both builds miss the 1 s target for a frequent command. That was so before, and this decision does not solve it.

**Not shown.** That fewer rules or decisions are broken is not measured. The deciding passage is in about a fifth of the answers, and word matching is what limits it. An agent that does not ask gets nothing from this change.

## Rejected alternatives

- **Put document bodies into the prompt.** Documents are found on demand, not injected (ADR-0634).
- **Print passages before the list.** The deciding passage reached the first 40 lines in 30 queries instead of 26, and the fitting document's path in 79 instead of 164.
- **Bound each passage.** With 1,200 bytes for each, the first 40 lines held it in 17, with 2,400 bytes in 15.
- **Name each owner rule in an open turn.** The names of 68 rules took 7,881 characters, and 7 of 15 answers passed 30,000.
- **Hold the agent until it opens a document.** The first count of what a hold gained was faulty. A later trial on 2026-12-26 ran 11 moments from 9 turns that had broken a rule, 66 answers for each way. Held answers broke the rule in 28 of 59 (7 unknown), answers only told to look again in 53 of 66, and untouched answers in 63 of 66. The bar set beforehand was p below 0.05 against both; it came to 0.0156 against untouched answers and 0.0625 against looking again. So the bar was missed and the effect stays unknown. How to count 15 answers that let a wrong draft stand decides whether the bar is met. A held answer read 335,666 tokens instead of 115,150 and took a median of 23.3 seconds instead of 7.2.

## Verification

- `packages/context/test/evidence-passages.test.ts`: blocks are whole, with exact bytes and headings.
- `packages/repository-context/test/evidence-passage-ranking.test.ts`: passages rank by their own words across documents.
- `apps/cli/test/knowledge-query-output.test.ts` and `knowledge-query-omitted-evidence.test.ts`: the order, the line on what is not shown, and a reason for every document without text, and a bounded answer under long headings.
- `packages/repository-context/test/evidence-omission.test.ts`: a document that was not ranked says so.
- `apps/cli/test/knowledge-query-applied-rules.test.ts`: the command the answer names prints the rule in full.
- `apps/cli/test/knowledge-query-unverifiable-evidence.test.ts`: rules are pointed to in an open turn and given in full outside one.
- After release, the installed build is measured for how often a query's fitting document is then read, with breaks, tokens, time, and unknowns (`pli_84280ba9`).
