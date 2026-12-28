# ADR-0988: Search a stored inverted index instead of rebuilding it for every query

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0499](../0499-reuse-content-bound-knowledge-preparation-projections.md), [ADR-0500](../0500-avoid-duplicate-knowledge-cache-representations.md), [ADR-0833](0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md), [ADR-0843](0843-recall-a-keyed-sources-checked-projection-when-building-the-lexical-index.md)
Amends: [ADR-0837](0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md) ("Field hashing is kept")
Amends: [ADR-0839](0839-keep-a-querys-concept-and-publication-reads-across-edits.md) (field analysis is no longer kept)
Related: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md)

## Context

Each `lervo knowledge query` is a new process. ADR-0499 and ADR-0843 store the term frequencies of every document, so a process does not analyze an unchanged document again. What they store is a list of documents, not an index. Each process therefore decoded and checked every document's frequency maps, and then read one entry per field of the whole corpus for each term it looked up (ADR-0833).

On this repository, with 2,216 ranked documents, that took about 317 ms of CPU time in each process: 124 ms to load the maps, 38 ms to build the index object, and 153 ms for the first search. Nothing in it depends on what was asked or on what changed. It grows with the repository, on every query.

## Decision

### The store holds the inverted index

The Lexical v2 adapter stores segments. A segment is an immutable inverted index of some of the corpus's sources: a table of exact terms and one of identifier terms, each term with the fields that hold it and its count there, and each source's key, projection hash, length, and fields. A table is one string that holds every term once and typed arrays that hold the postings, so loading a segment decodes no frequency per document. Looking up a term finds it in that string and reads only its own postings.

A segment stores no document text. Scores need the count of documents, their average length, and each document's length; the current corpus gives them, as before.

### A corpus takes what it can from stored segments

A source is found by the key ADR-0843 defines: its projection key, or a hash of its path and projection hash. A stored source is used only when it has as many fields as the corpus's source has. Only the sources no segment holds are analyzed, and they become one new segment. Postings of a source the corpus no longer holds are skipped.

### Segments are merged as they grow

A segment is merged into the next larger one unless that one is at least twice as large, and a segment is rewritten when more of it belongs to sources the corpus no longer holds than to sources it does. So a search reads few segments, one edited document rewrites a small segment and not the whole index, and the cost of a large merge is spread over the edits that led to it.

A segment's stored key is a hash of the source keys in it. A key determines its value, as ADR-0831 requires of its shards, so an unchanged segment is not written again.

### Scores and order do not change

The four branches, their weights, and the scoring formulas are the ones of adapter revision 7, so the adapter build id and the qualification bound to it stay. The stored projection's own build is now `lexical-v2-index-segments-v1`. A store of another build is not read, and the index is built from the current sources.

`term-scoring.ts` now holds the scoring formulas and names their constants. `index-segment.ts` owns one segment's layout, `index-segments.ts` decides which segments hold a corpus and what to store, and `corpus-postings.ts` reads them as one corpus.

### What this replaces

The field analysis cache and the per-process term postings are removed. ADR-0833's rule that a query pays only for the terms it asks for still holds, now without a pass over the corpus for each term.

## Verification

- `packages/search-adapter-lexical-v2/test/index-segments.test.ts` checks that a stored index answers without analyzing a source and leaves nothing to store; that it holds no text; that an edit analyzes only the edited source and keeps the large segment; that a removed source is not found; the size relation of segments through many edits; that a segment is dropped or rewritten when the corpus leaves it; that two sources of equal content stay two; and that an unreadable or malformed store is rebuilt.
- `packages/search-adapter-lexical-v2/test/indexer.test.ts` checks what each branch finds and how it weighs it, the phrase branch on a corpus where the other branches prefer the opposite order.
- 27 mutations of `ba16fa879` each fail at least one of these tests. The later commit names constants and moves formulas; the mutations were not run again on it.
- The previous and the new implementation answered 400 queries on this repository's ranked documents, each from a new and from a stored index. All 800 comparisons gave the same documents, scores, and order. The index part fell from about 317 ms to about 34 ms of CPU time in each process.
- [The measurements](../../../../evidence/quality/knowledge-query-stored-index.md) compare built CLIs of both implementations at two repository sizes.

## Limits

- This does not reach the 1 second target. It removes the index's share of a query's cost, and the measurements name the parts that remain.
- The cost of a query still grows with the repository: checking that no file changed reads the stat of every file, and the stored corpus is decoded whole. After an edit, the scan, its snapshot ids, and the corpus preparation run over the whole repository again. [ADR-0990](0990-prepare-only-what-an-edit-changed.md) takes the work after an edit, and [ADR-1043](1043-observe-a-reuse-checks-files-on-one-thread-beside-git.md) makes the check cheaper and says why it and the corpus read still cover everything.
- Finding a term searches the string of all terms, and the vocabulary of titles, paths, and labels is read from every exact term's postings. Both grow with the vocabulary, inside the 34 ms above.
- The first query after upgrading analyzes every document again.
- The before and after pairs measured the built CLI under load. The installed CLI was measured later, loaded and idle, in the same evidence page.
