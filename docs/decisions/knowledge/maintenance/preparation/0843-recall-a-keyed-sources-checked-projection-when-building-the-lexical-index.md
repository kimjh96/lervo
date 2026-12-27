# ADR-0843: Recall a keyed source's checked projection when building the lexical index

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0499](../0499-reuse-content-bound-knowledge-preparation-projections.md), [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md)
Amends: [ADR-0500](../0500-avoid-duplicate-knowledge-cache-representations.md) (the field analysis build is `v3` and stores one entry per source; a recalled source's text is not checked or hashed again)
Amends: [ADR-0833](0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md) ("Field analysis hashes each field": a keyed source's analysis is found by its key)
Amended by: [ADR-0988](0988-search-a-stored-inverted-index.md)
Related: [ADR-0837](0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md), [ADR-0840](0840-read-the-evidence-window-apart-from-a-querys-scan.md), [ADR-0842](0842-keep-only-unit-identities-in-a-querys-source-unit-cache.md)

## Context

ADR-0837 reuses a query's prepared corpus while everything it was read from holds, so a query on an unchanged repository reads no source again. Every query still builds the Lexical v2 index from that corpus, and the build did three things to every document of it:

- `prepareSearchCorpus` checked each source's text, labels, and title, copied the whole input with `structuredClone`, and hashed each source's title, labels, and text into its projection hash.
- The field analysis cache of ADR-0499 keyed each field by a canonical hash of its name, text, and weight, so it hashed every document's text a second time before it could reuse anything.
- The copy and both hashes read the whole text of every document, though none of it had changed.

On the installed 0.102.7, this was 118 ms of a query on an unchanged repository, as `pli_f103932d` records. The cost followed the size of the repository, not what changed.

## Decision

### A caller may key a source's projection

A search source may carry a `projectionKey`. Equal keys promise equal path, title, labels, and text. The key is not part of the corpus digest or the index id, so a keyed corpus and an unkeyed one with the same sources give the same index and the same answers.

Repository knowledge keys each ranked document without reading its text:

- Each prepared entry has a `searchKey`: a SHA-256 hash of the search text format, the publication's content hash, and the linked claims. The content hash is the SHA-256 hash of the publication's bytes, and the search text is those bytes decoded, a newline, and the claims, so the three determine the text. The format number changes whenever that derivation changes.
- Each ranked document's `projectionKey` is a SHA-256 hash of that search key, its title, its path, and its labels.
- A stored corpus keeps judgments and publication text, not entries, and rebuilds every entry, its search key included, when it is reused. A corpus stored before this change therefore gives keyed entries too.

### Corpus preparation recalls what it checked before

`prepareSearchCorpus` takes an optional recall from a projection key to the projection hash a previous preparation computed. For a keyed source that the recall answers, it does not check the text, labels, or title again and does not hash them; it uses the recalled hash. It still checks every source's reference, the key's own bounds, that the text is a string and the labels an array, duplicates, and the total length. It no longer clones the input; it copies each source's declared fields, with the labels as a new array.

### The field analysis cache holds sources, not fields

The Lexical v2 field analysis cache now stores one entry per source: its projection hash and the analysis of each of its fields. A keyed source's entry is stored under its projection key. An unkeyed source's entry is stored under a hash of its path and projection hash, so its text is hashed once, by corpus preparation. The cache answers a recall only from an entry it holds and has checked, and it reuses an entry only when it has one analysis for each field the source has. The build is now `lexical-v2-field-analysis-v3`, so a stored entry of the field-keyed build is a miss and its fields are analyzed again.

Only an entry a preparation stored can answer a recall, and a preparation stores an entry only for a source it checked and hashed, so a recalled source passed the same checks under the same key.

## Verification

- `packages/search/test/search.test.ts` checks that a recalled source keeps the corpus digest of an unkeyed one, gets its labels copied, and skips the content checks, that an unrecalled source with the same bad text fails the content contract, and that an empty key is refused.
- `packages/search-adapter-lexical-v2/test/indexer.test.ts` checks that an index built again from a keyed corpus, with every text replaced by a control character, gives the same index id and hits and analyzes no field; that a source whose key changes is analyzed again and indexed like an unkeyed one; that a key the cache does not hold gets the content checks; and rebuilds from the current input when a stored entry is malformed, has fewer analyses than its source has fields, or comes from the v2 build.
- `packages/repository-knowledge/test/ranker-projection-key.test.ts` checks that a prepared entry's search key moves with the content hash and with the claims; that a ranked document's projection key moves with its search key, title, path, and each label, and not with its text or concept id; and, on a fixture repository, that fresh and reused preparations give the same keys, that equal keys go with equal title, path, labels, and text, and that editing one document moves only that document's key.
- Two mutations each fail at least one of these tests: reusing an entry with fewer analyses than fields, and leaving the labels out of the projection key.
- Built CLIs of `b1b8d4fe2` and of this change ran in 24 alternating pairs on one clone of this repository, as [the measurements](../../../../evidence/quality/knowledge-query-recalled-projection.md) record. On an unchanged repository, CPU time was 2,027 ms at p50 and 2,127 ms at p95 instead of 2,113 ms and 2,205 ms, lower in 20 of 24 pairs, with a paired median of −62.2 ms. Every run gave the same answer, and no run prepared the corpus again.

## Limits

The built CLI was measured, not the installed CLI; installed runs are recorded after a release carries this decision. One repository at one size was measured, under load. The paired difference is smaller than the 118 ms measured on the installed 0.102.7, and the measurements do not account for the gap.

Building the index still checks every stored field analysis it reuses, every source's term frequencies, and still computes the corpus digest over every source, so those parts still follow the size of the repository; `pli_f741316a` takes them up with the other parts an unchanged query spends.

The first query after upgrading analyzes every field again, because entries of the v2 build are misses.
