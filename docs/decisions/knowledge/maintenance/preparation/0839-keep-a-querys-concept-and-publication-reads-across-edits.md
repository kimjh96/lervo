# ADR-0839: Keep a query's concept and publication reads across edits

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0837](0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md)
Amended by: [ADR-0906](0906-search-every-current-document.md) (a record for each current document)
Amended by: [ADR-0990](0990-prepare-only-what-an-edit-changed.md) (the edited case)
Amended by: [ADR-0988](0988-search-a-stored-inverted-index.md) (field analysis is removed, not kept)
Amended by: [ADR-0840](0840-read-the-evidence-window-apart-from-a-querys-scan.md) (the witness schema)
Amended by: [ADR-1185](following/1185-follow-the-files-that-came-and-went-in-a-query.md) (the witness names a concept read without a publication too)
Amended by: [ADR-1209](following/1209-follow-stored-knowledge-that-moved-in-a-query.md) (a read that no stamp vouched for is kept under the stamp of no file)
Related: [ADR-0829](0829-reuse-an-unchanged-files-reading-across-query-processes.md), [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md), [ADR-0833](0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md)

## Context

ADR-0837 reuses a query's prepared corpus while everything it was read from holds. After an edit the check fails, and preparation reads every concept file and every publication again, then stores the whole corpus. ADR-0837 measured that path at 182 ms more CPU time than before it, at the paired median, and accepted the cost until `pli_6dcbd9c3` made a query after an edit prepare and store only the documents the edit touched.

Two parts of that cost came from the corpus itself. Each stored entry held its search text and judgments, so an edit that changed one claim or one freshness changed the entries it touched, and the stored corpus had to be read before it was written so that unmoved shards were kept. Preparation also read every concept file through the `concept-sidecars` cache and every publication from disk, although an earlier query had read the same bytes.

## Decision

### The corpus keeps reads, not entries

The `corpus` cache now keeps one record per concept file: the file, the stamp that vouched for its bytes, the concept it decoded to, and, when its publication was read under a stamp that vouched for the bytes, that stamp and the publication's text and content hash. `PreparedConceptReads` in `packages/repository-knowledge/src/prepared-concept-reads.ts` owns these records. A record's key is the SHA-256 of the V8 serialization of the file, the concept stamp, and the publication stamp, so a key determines its value under the cache header, as ADR-0831 requires. An edit to one document changes one record's key and moves only the shard that holds it.

The witness keeps, per entry in order, the key of its record and the judgments made of it: freshness, assurance, the historical marker, and the linked claims' statements. A reused corpus rebuilds each entry from its record and its judgments. The witness schema is now 2, so a witness stored under ADR-0837 is not reused.

### Preparation reads only what its stamps no longer vouch for

A preparation after an edit reads the stored records before it reads stored knowledge:

- **Concept file.** When the read recorder's stamp of the file, taken before it is read, equals the record's stamp, the kept concept is validated again with the concept sidecar contract and the file is not read. A kept value that fails validation is decoded again from the file.
- **Publication.** When the walk reached the publication and its stamp in this preparation's scan fingerprint equals the record's publication stamp, the kept text is used and the file is not read. A stamp names the file by device and inode and its last change, so the same stamp means the same bytes, whichever path reached it.
- **Racy stamp.** A stamp within the racy window of its observation vouches for nothing. Such a file is read, and its read is not kept.
- **Publication outside the walk.** It is read again. Only the whole witness vouches for one, because the walk did not list its directories.

Freshness, assurance, claims, and the historical marker are judged again by every preparation, because they depend on claims, the decision taxonomy, and impact analysis, which these records do not hold.

Records are kept only under the build and scan inputs they were read with. A change to either, such as a smaller file byte limit, keeps none of them. A preparation stopped by its deadline or a failure stores only its scan's per-file caches, as ADR-0838 decides, and no records.

### The concept sidecar cache is retired from the query

Queries no longer read or store `concept-sidecars`. Each write to the preparation store removes its manifest and its shard directory, and a link left in place of the directory is removed without following it. Repository layout migration still decodes concepts with `ConceptSidecarCache` in memory.

### The stored corpus is not keyed again on read

A reader keeps each record under the key it was stored under. It does not compute the key again. The writer keys every record with the same function, and a shard is read only when its content digest holds, so computing the key again caught no case the store does not catch, and it cost 10 ms of CPU time on every reused query.

### The cost that remains on an unchanged repository is accepted

A reused corpus now deserializes each record's concept, which an ADR-0837 entry did not carry: 1.1 MB over 1,998 records in the measured clone, 4.5 ms warm. Over 16 alternating pairs, an unchanged query used 5 ms more CPU time at the paired median than ADR-0837, and was lower in 7 of 16 pairs. The cost is accepted because the concept is what lets a query after an edit skip decoding every concept file. It is removed by `pli_f741316a`, which takes up the parts of an unchanged query that stand between it and the 1 second target. That follow-up is done for this part when the reused corpus no longer decodes concepts and alternating pairs show no added CPU time against ADR-0837.

### Parts that still follow the repository after an edit

| Part                                     | After this decision                                                                                  | Follow-up      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------- |
| Concept files are read                   | Only those whose stamp moved or is racy.                                                             | None           |
| Publications are read                    | Only walked ones whose stamp moved or is racy, and every one outside the walk.                       | None           |
| The corpus is stored                     | Only the shards whose keys moved. The one read that supplies kept records also keeps unmoved shards. | None           |
| Every source-units shard is read         | Read as before.                                                                                      | `pli_10466b54` |
| Every source's units are validated       | Validated as before.                                                                                 | `pli_10466b54` |
| Impact analysis runs over the whole scan | Runs as before.                                                                                      | `pli_10466b54` |
| Field analysis hashes each field         | Kept, as ADR-0837 records.                                                                           | `pli_f741316a` |

## Verification

- `packages/repository-knowledge/test/prepared-concept-reads.test.ts` shows that after one publication is edited a query reads only that publication and stores one corpus shard again; that a concept whose title changed is decoded again alone and the next query reuses the whole corpus with the same answers; that neither a racy publication read nor a racy concept read is kept; that a publication directory replaced by a link is read again and leaves the answer; that after the file byte limit is lowered a query gives the answers of a preparation without caches; and that no witness is stored when the concept reads it names could not be stored.
- `packages/repository-knowledge/test/query-preparation-abort.test.ts` and `query-preparation-keeps-scan.test.ts` from ADR-0838 pass with the corpus keeping reads: a stopped preparation leaves only `file-reads` and `source-units`.
- `packages/repository-knowledge/test/preparation-cache-shards.test.ts` shows that a write removes the retired `concept-sidecars` manifest and shards, and removes a link in place of its shard directory without touching what it points to.
- `packages/repository-context/test/repository-knowledge-cache.test.ts` now corrupts each cache a query keeps, `file-reads`, `source-units`, `corpus`, `corpus-witness`, and `ranker`, and shows that each still gives the answers of a preparation without caches.
- The ADR-0837 tests in `packages/repository-knowledge/test/prepared-corpus.test.ts`, `query-read-observation.test.ts`, `query-publications.test.ts`, `store-reader.test.ts`, `query-preparation-abort.test.ts`, and `historical-publication.test.ts` pass.
- Each of these 10 mutations fails a test: vouching for a racy stored-knowledge stamp; using kept publication text when the walk did not reach the publication; leaving the concept stamp or the publication stamp out of a record's key; using a kept concept without comparing its stamp; vouching for a racy walked stamp; using kept text without comparing the publication stamp; keeping a publication read that no stamp vouched for; keeping records whose scan inputs differ; and storing the witness when its concept reads were not stored. An eleventh, keeping a concept read whose stamp was racy, changes no result: such a record has no stamp, so the reader leaves it out.

[The measurement page](../../../../evidence/quality/knowledge-query-kept-concept-reads.md) records the method and [the evidence](../../../../evidence/quality/knowledge-query-kept-concept-reads.json) each run. Over 16 alternating pairs in each case:

| Case                | Before      | CPU p50 and p95, before → after         | Wall p50 and p95, before → after        | Pairs lower, CPU and wall | Paired median CPU difference |
| ------------------- | ----------- | --------------------------------------- | --------------------------------------- | ------------------------- | ---------------------------: |
| One document edited | `a4b7e185f` | 3,302 ms, 3,495 ms → 2,983 ms, 3,154 ms | 6,019 ms, 8,051 ms → 5,802 ms, 7,756 ms | 16 and 8 of 16            |                    −319.5 ms |
| Nothing changed     | `47ab1a751` | 948 ms, 1,021 ms → 957 ms, 1,031 ms     | 1,916 ms, 2,943 ms → 1,653 ms, 4,073 ms | 7 and 10 of 16            |                        +5 ms |

All 64 runs gave the same answer. The edited case shared the machine with a mutation run, at a one-minute load average of 23.1; the unchanged case ran at 19.9.

Limits: built packages were measured, not the installed CLI; one repository at one size was measured; p95 over 16 runs is the largest value; the edited case was measured against `a4b7e185f`, before ADR-0837, because `pli_6dcbd9c3` is done when an edited query costs no more than it did then.
