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

- **The place.** `document:line`, the line that writes the file's path. A paragraph can be wrapped over many lines, so where it begins says little: in `axli`, 168 of 743 places stood more than 5 lines above the name, and the farthest 150. It is read from the checkout the call works in, because that is the text the agent will open. A document this checkout does not hold, or that does not write the path there, is named without a line.
- **The words.** The first document also shows the words around the path: from the sentence that names it, within its paragraph, list item, or table row, at most 160 characters. The path itself is always among them, because words from elsewhere in a long paragraph would read as if they were about the file. The words help to decide whether to open it. They are no answer: the heading says that a condition or an exception may stand beside them.
- **The order.** A document that is no decision record says what holds now, so it comes first. Decision records follow, newest first, because a later one may have changed an earlier one.
- **Two at most.** The rest is a count, and no place is looked for in them.

In the notice, every file gets its places before any file gets its words, so the words never leave a file out. The bound of 1,500 characters, the room, and the rule of once per file in a context stay as ADR-1022 set them.

`namingDocuments` in `packages/repository-knowledge/src/document-place.ts` owns the place and the order. It searches a document for the path and looks only at the lines around it; a document's lines are counted once for all files of a call. `namedFileLine` in `apps/cli/src/governing-preference.ts` owns the line. In `--json`, `naming.named[].documents` is now an object: `first` holds up to two documents with `path` and `place`, where `place` is null when no line is known, and `others` holds the paths of the rest.

## Measured

On the source of this change, not on an installed release, each notice in an empty session and against the stored index of its repository.

The 2,293 notices of `lervo` on 2026-12-29 UTC:

| For one notice  | Before  | After     |
| --------------- | ------- | --------- |
| Files left out  | 0       | 0         |
| Characters, p50 | 339     | 519       |
| Characters, p95 | 850     | 1,166     |
| Characters, all | 952,659 | 1,425,564 |

Time, in alternated rounds on a busy Mac, so rounds of the same code differ:

| Notices                                           | Before, p95 | After, p95   |
| ------------------------------------------------- | ----------- | ------------ |
| `lervo`, the first 1,000 of that day              | 1.8, 3.4 ms | 1.6, 2.3 ms  |
| `axli`, the files of 150 commits, one by one      | 0.6, 0.6 ms | 3.1, 15.6 ms |
| `axli`, all files of each commit in one call (\*) | 2.2, 3.8 ms | 9.9, 83.7 ms |

(\*) A commit holds more files than a call does. `axli` keeps decisions in single documents of over 800 KB, so this is the hard case. In these 150, the files left out rose from 151 to 182 of 1,029, because each line is longer; the answer counts them, and their next call names them.

In `lervo`, `axli`, `flemo`, `shiflo`, and `argo`, all 3,533 places stand on a line that writes the path, and the words of all 2,895 first documents hold it. Another 15 documents do not write the path in the checkout and are named without a line.

The notices of a day take about half as many characters again. The target for the whole hook is 200 ms at p95.

**After a day of use: no rise shown.** Release 0.111.6 holds this change. Its first day, 2026-12-30 from 11:20 to 2026-12-31 11:15 UTC, was counted the same way as the windows before it: of the files changed in a context and named by a document, how many had one of those documents open before the edit. The count is by file, because it does not depend on how many documents a line names. The ranges are drawn by session.

| Window (UTC)                    | Files | One document open before the edit | 95%       |
| ------------------------------- | ----- | --------------------------------- | --------- |
| 2026-12-28                      | 309   | 92 (30%)                          | 16 to 44% |
| 2026-12-29, 14:20 to 23:30      | 204   | 87 (43%)                          | 27 to 56% |
| 2026-12-29 23:30 to 12-30 11:17 | 262   | 53 (20%)                          | 12 to 28% |
| The first day of 0.111.6        | 526   | 178 (34%)                         | 22 to 47% |

- The ranges overlap, so it cannot be said that agents open more. When an edit was made is known only from its commit for 48 of the 526 files.
- The product's own count of `lervo` turns rose from 58 of 193 documents (30%, 2 turns unknown) in the last 13 hours before to 94 of 203 (46%, 17 unknown). The same release changed what that count judges ([ADR-1132](1132-judge-a-turn-by-the-documents-that-name-the-file-it-changed.md)). Counted the new way, two days from before the change go from 26% to 50% and from 24% to 46%, so the rise looks like the count's and not the reading's.
- Cost: 1,970 notices with 1,275,977 characters that day, 648 for one notice, against 429 before. Their tokens were not measured. The whole pre-tool hook took 293 ms at p50 and 955 ms at p95 before, 229 and 990 ms after; the notice's part of it was not told apart.
- The count calls a document "not opened" also where the words in the notice were all the agent needed. Whether edits made without opening it break what it says is not known.

The notice is not changed a third time on these numbers (`pli_9a939b36`).

## Rejected alternatives

- **Name every document with its place.** The rows above say that five names are read as none.
- **Show the whole part.** It would become the text agents work from, without the conditions around it, and would take the room of rules. Documents are found on demand (ADR-0634).
- **Rank by how often a kind of document was opened.** The order would follow habit, not what holds.
- **Take the line from the relation web.** It was read when the index was made, often from another checkout, so it can point at other text.
- **Hold the edit until a document is opened.** ADR-1022 rejected it, and the reason stands.

## Limits

- The place is the first line that names the file. A later one can say more.
- A sentence is told by its end mark and a space, so an abbreviation can begin the words too late.
- An older specification that no longer holds still comes before a newer decision. Freshness is judged elsewhere and is not part of the line.
- Whether the turn's verdict counts a read of the named part, and whether it should judge documents that name only a folder, does not change here. A change of that count is reported apart from a change in reading.

## Verification

- `packages/repository-knowledge/test/document-place.test.ts`: the line that names the file, the words around it and their bound, long wrapped paragraphs, links and longer paths, and the order.
- `apps/cli/test/terminal-governing-documents.test.ts`: the line with and without room for its words, the checkout it is read from, and places before words.
- `apps/cli/test/governing-preference.test.ts` and `apps/cli/test/knowledge-query-output.test.ts`: the same in a query's answer.
