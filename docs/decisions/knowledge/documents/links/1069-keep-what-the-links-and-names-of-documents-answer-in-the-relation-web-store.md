# ADR-1069: Keep what the links and names of documents answer in the relation web store

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0551](0551-measure-the-document-link-web-deterministically.md) (where the answers are kept, and what a look reads), [ADR-0552](../../../execution/grounding/0552-check-changes-against-the-canon-that-names-them.md) (where the governing index is kept, and its 4 MiB bound), [ADR-0556](../../../execution/grounding/0556-rank-canonical-documents-that-name-the-task-paths-first.md) (where the index is read), [ADR-0880](0880-count-a-missing-back-link-by-the-planners-own-answer.md) (decision 5: what is unknown when the relation web cannot refresh), [ADR-1023](../../../execution/grounding/1023-let-any-current-document-that-names-a-file-govern-it-wherever-it-stands.md) (what a refresh does when the policy cannot be read)
Related: [ADR-0562](../../../foundation/0562-one-relation-web-one-context-assembler-and-a-stop-ledger.md) (one relation web)
Work records: `pli_b1877b7b`, `pli_1e6bf4a7`, `pli_dee6a1f8`

## Context

The resident looks at the link web of each repository in the background. When one document had been edited, that look still did work for every document: it listed and took a stat of each, built the whole relation web and compared it with the stored one, built the whole governing index, searched every link, and wrote two JSON files. At 7,234 current documents this took about 900 ms of CPU time.

The two files were also saved apart from the store and from each other, so one could stay behind. After a failed save, or a document that was changed and put back while a look ran, the governing index kept an answer for text that was gone, and no later look corrected it.

A turn end already brought the relation web to a change without reading the rest. Only the answers derived from the web had no such way.

## Decision

1. **The answers are rows of the relation web's store.** The governed paths, the broken links with the counts and orphans, and the amendments not named back are stored beside the web they follow from. They change in the transaction that changes the web, so none can stay behind another.
2. **A change finds again only what it reaches.** The refresh reads what the changed documents decide before the write and after it, and finds those answers again. A path that appears or goes also reaches the documents that link to it. A project in a folder of its Git checkout is brought to a change the same way; until now it needed a whole refresh each time. Each rule stays one function, which a change and a whole refresh both use. `packages/repository-knowledge/src/relation-web-derived-rows.ts` holds the order, `packages/repository-knowledge/src/link-web-store.ts`, `packages/repository-knowledge/src/missing-backlink-store.ts`, and `packages/repository-knowledge/src/governing-store.ts` each answer, and `packages/repository-knowledge/src/relation-web-store-update.ts` says which paths differ.
3. **A look every hour covers every file.** Git does not name a file marked `assume-unchanged` or `skip-worktree`, nor what an exclude file outside the checkout hides. The whole refresh, which found these on every look before, runs once an hour and derives every answer again.
4. **Stored answers count only beside the build they were stored with.** An earlier release that writes the web leaves them as they were. They are then absent, never old, and the next refresh is a whole one.
5. **A refresh that fails gives its reason and no count.** ADR-0880 left only the count of missing back-links unknown, because the link counts came from another source. All of them now come from the store, so the whole measure is unknown with `relation_web_stale`.
6. **A caller reads the part of the governing index it asks about.** The index is not one file anymore, so its 4 MiB bound, the note that took its place, and `governing_index_too_large` are gone.

## What a look costs

Medians of one look in milliseconds, as elapsed time and CPU time with that of Git. Each version had its own copy of the same checkout and they took turns, 10 pairs for each case, load average 9 to 11.

| Current documents | Unchanged, before | after    | One document edited, before | after    |
| ----------------- | ----------------- | -------- | --------------------------- | -------- |
| 1,803             | 58 / 104          | 46 / 72  | 263 / 392                   | 56 / 80  |
| 3,608             | 70 / 133          | 50 / 90  | 320 / 550                   | 56 / 94  |
| 7,234             | 110 / 228         | 62 / 121 | 495 / 887                   | 64 / 124 |

The counts were equal in all 60 pairs, and the new version used less CPU in each. Of its CPU time, the process itself took 34 to 51 ms at every size, with no trend. Git took the rest: 30 ms at the smallest size and 87 ms at the largest. The hourly look at every file still follows the number of documents: 152 ms elapsed at 1,803 and 341 ms at 7,234 (medians of 5, without the CPU time of Git). These are development measurements; the time in an installed host is unknown.

## Limits

- `git status` looks at each file once. That is the step of an ordinary look that still follows the number of files, and it is what finds an edit nobody announced. While Git's index does not have the files' current stats, as in a checkout that was just copied, Git reads every file each time until another Git command refreshes the index: 433 ms at 7,234 documents.
- The counts are read from one row for each document (`link_documents`).
- What differs from the commit is looked at again each time, so an ordinary look also follows the uncommitted change. With more than 1,000 such paths, or before the first commit, it is a whole refresh.
- An edit that only decision 3 finds is unknown for up to an hour. Before, the next look found it.
- The answers name their web by its build time and revision, the only values that every release writes. If an earlier release stores another web in the same millisecond and at the same revision, its web is read with the answers of the one before, until the next look at every file. A difference of one millisecond is enough to tell them apart.
- An earlier release makes the two JSON files again for itself. The store is rebuilt from the documents, so nothing is lost either way.

## States, privacy, and failure meaning

- `.lervo/state/relation-web.sqlite` gains `governed_paths`, `link_documents`, `link_rows`, `broken_links`, and `missing_backlinks`, and the key `derivedBasis`. It holds repository paths, line numbers, and hashes, and no document text. It stays private and rebuildable.
- `.lervo/state/link-web.json` and `.lervo/state/governing-index.json` are removed after a look at every file, whether repository health or a lint makes it. A folder with either name stays.
- A `derivedBasis` that does not read counts as none, so the next look covers every file and derives every answer again.
- When the knowledge policy cannot be read, a refresh goes on with the record folders that were last read, so the governing answers follow the documents. ADR-1023 failed the refresh and kept the last index. Records still do not govern: when no folders were ever read, which documents govern is unknown. `knowledge_policy_unreadable` on the Find measure says that the folders are the last known ones. No event is added.

## Verification

- `packages/repository-knowledge/test/relation-web-derived-rows.test.ts` makes 160 rounds of random edits, moves, removals, and commits from four seeds, and compares every derived row after each with a store built from nothing.
- `packages/repository-knowledge/test/repository-link-web.test.ts` compares looks with those of a checkout that never kept anything, from the whole checkout and from a change. It holds the failed save and the documents changed and put back during a look, and names the documents each look reads.
- `apps/cli/test/repository-health-link-web.test.ts` covers the same through the health prefetch.
