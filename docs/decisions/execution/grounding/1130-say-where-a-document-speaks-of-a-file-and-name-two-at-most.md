# ADR-1130: Say where a document speaks of a file, and name two at most

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-1022](1022-name-the-documents-that-govern-a-file-before-it-is-edited.md) (what a line gives, how many documents it names, and their order)
Related: [ADR-1023](1023-let-any-current-document-that-names-a-file-govern-it-wherever-it-stands.md), [ADR-0965](0965-answer-a-query-with-documents-and-their-best-passages-first.md)

## Context

ADR-1022 names the documents of a file before the file is edited. The names arrive, and the documents stay closed (`pli_9a939b36`).

The transcripts of `lervo` were read for two windows: the whole of 2026-12-28 UTC, and 2026-12-29 from 14:20 to 23:30, after release 0.111.3. Each row is one document a notice named for one file that the same context then changed. In 489 rows the notice came before the edit and the document was not open yet. The agent opened it before the edit in 55 of them (11%).

What decides it is how much was asked for:

| Documents named for the file | Rows | Opened before the edit |
| ---------------------------- | ---- | ---------------------- |
| 1                            | 176  | 37 (21%)               |
| 2                            | 118  | 13 (11%)               |
| 3                            | 31   | 2 (6%)                 |
| 4                            | 50   | 2 (4%)                 |
| 5 or more                    | 114  | 1 (1%)                 |

- The line gave a name and no place. `delivery.md` is 185,646 bytes and speaks of `apps/cli/src/terminal-governing-documents.ts` in one paragraph. The documents named for the changed files of one session's hour hold 119,336 characters at p50.
- The names stood in path order, so `docs/decisions/` came before `docs/foundation/` and `docs/specifications/`. A file with more than five documents hid the last ones in a count. Specifications were opened most: 35 of 104 rows, against 10 of 333 for decision records.
- Many of the parts that name a file only list it, as a test under "Verification". The name alone does not say which kind it is.

These are differences between rows, not proof of a cause: a file with one document may also be a file whose document matters more.

## Decision

A line about a file, in the pre-tool notice and in a query's answer, gives what a reader needs to open the right part:

- **The place.** `document:line`, where the paragraph, list item, or table row that names the file begins. It is read from the checkout the call works in, because that is the text the agent will open. A document this checkout does not hold, or that does not write the path there, is named without a line.
- **The words.** The first document also shows how that part begins, at most 160 characters. The words help to decide whether to open it. They are no answer: the heading says that a condition or an exception may stand beside them.
- **The order.** A document that is no decision record says what holds now, so it comes first. Decision records follow, newest first, because a later one may have changed an earlier one.
- **Two at most.** The rest is a count.

In the notice, every file gets its places before any file gets its words, so the words never leave a file out. The bound of 1,500 characters, the room, and the rule of once per file in a context stay as ADR-1022 set them.

`namingDocuments` in `packages/repository-knowledge/src/document-place.ts` owns the place and the order. `namedFileLine` in `apps/cli/src/governing-preference.ts` owns the line. In `--json`, each entry of `naming.named[].documents` is now an object with `path` and `place`; `place` is null when no line is known.

## Measured

On the source of this change, not on an installed release. The 2,293 notices of 2026-12-29 UTC were replayed through the notice before and after the change, each in an empty session, against the same stored index:

| For one notice  | Before  | After      |
| --------------- | ------- | ---------- |
| Files left out  | 0       | 0          |
| Characters, p50 | 337     | 518        |
| Characters, p95 | 840     | 1,177      |
| Characters, all | 949,305 | 1,433,490  |
| Time, p50       | 0.5 ms  | 1.1–1.4 ms |
| Time, p95       | 2.6 ms  | 4.5–7.2 ms |

The notices of a day take about half as many characters again. The target for the whole hook is 200 ms at p95.

**Not shown.** Whether agents open more. One whole UTC day on an installed release is counted the same way as the windows above. The count to compare is by file, because it does not depend on how many documents a line names: of the files changed in a context and named by a document, one of those documents was open before the edit for 92 of 309 (30%) on 2026-12-28, and for 87 of 204 (43%) in the 9 hours of 2026-12-29.

## Rejected alternatives

- **Name every document with its place.** The rows above say that five names are read as none.
- **Show the whole part.** It would become the text agents work from, without the conditions around it, and would take the room of rules. Documents are found on demand (ADR-0634).
- **Rank by how often a kind of document was opened.** The order would follow habit, not what holds.
- **Take the line from the relation web.** It was read when the index was made, often from another checkout, so it can point at other text.
- **Hold the edit until a document is opened.** ADR-1022 rejected it, and the reason stands.

## Limits

- The place is the first part that names the file. A later part can say more.
- An older specification that no longer holds still comes before a newer decision. Freshness is judged elsewhere and is not part of the line.
- Whether the turn's verdict counts a read of the named part, and whether it should judge documents that name only a folder, does not change here. A change of that count is reported apart from a change in reading.

## Verification

- `packages/repository-knowledge/test/document-place.test.ts`: where a part begins, its words and their bound, links and longer paths, and the order.
- `apps/cli/test/terminal-governing-documents.test.ts`: the line with and without room for its words, the checkout it is read from, and places before words.
- `apps/cli/test/governing-preference.test.ts` and `apps/cli/test/knowledge-query-output.test.ts`: the same in a query's answer.
