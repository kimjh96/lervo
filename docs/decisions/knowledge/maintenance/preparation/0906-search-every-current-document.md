# ADR-0906: Search every current document, registered or not

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0837](0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md) (what a corpus is made of)
Amends: [ADR-0839](0839-keep-a-querys-concept-and-publication-reads-across-edits.md) (what a corpus record is made from)
Amends: [ADR-0525](../0525-bootstrap-knowledge-in-a-fresh-clone.md) (what a query of an unbuilt checkout searches)
Related: [ADR-0903](../../../execution/grounding/0903-weigh-canon-that-names-only-a-directory-as-weak-evidence.md) (the order of what is found)

## Context

A query searched the concept files in the store, not the documents in the repository. A document written after the last compilation had no concept file, so no query could return it, however well it matched. Three more limits hid documents the same way: a query read no file over the context source bound of 128 KiB, the search corpus refuses a source over 131,072 characters, and one refused source refuses the whole corpus.

None of this was reported. A query over a repository whose knowledge was compiled long ago answered from what was left, and looked complete.

The effect depends on the repository. On 2026-12-23 `axli` had 15 searchable documents and a query searched 5. In `argo`, 60 replayed commits expected 69 documents, and the search returned 31 of them in its top 20.

## Decision

- **What is searched.** Every registered concept, and one concept for each current document that no concept file registers. `packages/repository-knowledge/src/current-document-concepts.ts` derives them from the scan. Registration only adds what it holds, such as a deprecation.
- **One identity.** `packages/repository-knowledge/src/document-concepts.ts` alone says which files are documents and what their identity and title are. The compiler and the query both call it, so a document keeps its identity when it is registered later. A checkout whose knowledge is not built is searched by its documents alone, and the query says so. A registration that still names a moved document's earlier path yields to the document at its current path.
- **Length.** A query reads a document up to the scan policy's `limits.maxFileBytes`. `packages/repository-context/src/search-source-parts.ts` gives a long document to the search as several sources, cut before a heading where there is one. A search counts documents, not parts: a document takes its best place in each branch and one place on the page, and a withheld document takes none. A page therefore holds the asked number of documents whenever that many match. `packages/search-adapter-lexical-v2/src/rank-fusion.ts` owns this.
- **A corpus over its limits.** The search corpus holds 4,096 sources and 16 Mi characters. `searchSourcesWithinCorpus` in `packages/search/src/corpus.ts` takes whole documents in order while they fit: documents of one source before longer ones, and within each, current before historical and registered before unregistered. The rest are named as unsearched, and the query still answers.
- **What is not searched is named.** `packages/repository-knowledge/src/unsearched-documents.ts` reports each reason with a count of all its documents and up to five paths. The reasons are `file_size_limit`, `binary_content`, `invalid_utf8`, `scan_budget`, `search_corpus_limit`, and `unreadable`. Policy exclusions and secret candidates are left out on purpose and are not reported.
- **Prepared text keeps its bound.** Each hit carries `byteCount`. `packages/repository-context/src/context-sized-hits.ts` keeps hits over 128 KiB out of prepared context, which takes the next hits instead. The query command still names them.

No rule names a repository, a path, or a query.

## Measurement

The product code ranked the same cases as ADR-0903 on 2026-12-23. Each cell is how many expected documents were found before and after this decision, both with ADR-0903 in place. One run, on one Mac.

| Repository, cases                           | Expected | Top 5    | Top 10   | Top 20     |
| ------------------------------------------- | -------- | -------- | -------- | ---------- |
| `argo`, 60 replayed commits                 | 69       | 26 to 64 | 31 to 69 | 31 to 69   |
| `lervo`, 24 reviewed queries                | 60       | 28 to 28 | 38 to 38 | 45 to 46   |
| `lervo`, 9 queries before a canon edit      | 9        | 3 to 3   | 5 to 5   | 6 to 6     |
| `lervo`, 60 replayed commits                | 154      | 59 to 58 | 89 to 88 | 107 to 107 |
| `lervo`, 95 queries whose turn cited an ADR | 236      | 67 to 67 | 92 to 92 | 117 to 113 |
| `flemo`, 26 replayed commits                | 99       | 12 to 12 | 22 to 22 | 32 to 32   |
| `shiflo`, 60 replayed commits               | 325      | 27 to 27 | 42 to 42 | 64 to 64   |

CPU time of a warm preparation, the median of 7 runs, in two rounds that alternated before and after. The load average was 19 to 28.

| Repository | Before, ms | After, ms |
| ---------- | ---------- | --------- |
| `axli`     | 130, 135   | 165, 171  |
| `argo`     | 198, 193   | 219, 209  |
| `flemo`    | 107, 93    | 97, 97    |
| `shiflo`   | 164, 169   | 147, 157  |
| `lervo`    | 575, 521   | 579, 460  |

What it costs: `axli` spends 35 to 36 ms more, because it searches three times as many documents, and `argo` 16 to 21 ms more. The other three show no steady cost. The gain is in `argo`, whose documents were mostly not registered. In `lervo`, where nearly all were, documents that were not searched before now take places: the cited cases lose 4 expected documents in the top 20 and the replayed commits lose 1 in the top 5 and the top 10.

Limits:

- `axli` had no usable replay case, so only its document count and cost are known.
- A repository over the corpus limits is searched in part. `lervo` was at 0.76 of the characters. The separate product search in `packages/search-local` still refuses a corpus over them.
- Finding a document is not following it. Whether agents then follow the decision is measured on the installed build (pli_3249b01e).

## Failure meaning

A document reported as unsearched may hold the answer, so its absence from the results says nothing about it. A document that changes while it is read is `unreadable`, and that preparation stores no witness, so the next query reads it again. No execution event changes. The corpus and record schema versions rise, and an older stored corpus is prepared again.
