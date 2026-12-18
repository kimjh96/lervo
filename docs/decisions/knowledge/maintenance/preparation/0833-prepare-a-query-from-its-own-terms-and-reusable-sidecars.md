# ADR-0833: Prepare a query from its own terms and reusable sidecars

Status: `accepted`
Decision date: 2026-12-18
Amends: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md)
Related: [ADR-0499](../0499-reuse-content-bound-knowledge-preparation-projections.md), [ADR-0500](../0500-avoid-duplicate-knowledge-cache-representations.md), [ADR-0461](../../../operations/services/0461-drive-resident-runtime-service-work-from-changes-not-timers.md)

## Context

ADR-0831 made cache input and output follow the change. It listed six parts of query preparation that still follow the size of the repository and left them as one follow-up. This decision profiles each part on a query in a repository where nothing changed. Of the six, it removes the repeated sidecar decoding and most of the lexical index build, and keeps four with a stated reason. The profile found two more parts: per-entry term sets, which it removes, and publication reads, which it keeps.

Profiles were taken with `node --cpu-prof` on clones of this repository at `fa0406f4f`, with 9,393 tracked files and 1,991 knowledge publications, every preparation cache warm, and nothing changed since the previous run. Four runs of each build alternated under a load average near 30. Median sampled milliseconds per part:

| Part                                             | Before | After |
| ------------------------------------------------ | -----: | ----: |
| Walk, with an `lstat` of every file              |  1,506 |   935 |
| Shard reads                                      |    583 |   659 |
| Unit extraction and validation                   |    493 |   378 |
| Impact analysis                                  |  1,023 |   428 |
| Concept sidecar decoding                         |  1,373 |   118 |
| Lexical index construction                       |  1,512 |   706 |
| Field analysis lookup, within index construction |    478 |   306 |
| Entry term sets                                  |    650 |    14 |
| Publication reads                                |    633 |   779 |
| The query itself                                 |     29 |   233 |

A part's time includes the frames it calls, and the profiler loses the caller of an asynchronous continuation, so the parts overlap, miss some file system time, and do not add up. The change does not touch the walk, shard reads, units, impact analysis, or publication reads; their numbers differ between builds by as much as a factor of two, which is the noise of this load. Only a difference much larger than that is read as the change's effect.

## Decision

### The lexical index builds postings for a search's own terms

The Lexical v2 index built an exact and an identifier posting list for every term in the corpus each time it was constructed, built the trigram table for every term in the vocabulary, and normalized the text of every field. A query then used the postings of a handful of terms.

The index now keeps the analyzed fields as they are. Each search assembles the postings of the terms it asks for, once per term, from each source's field frequency maps and weights. The trigram table covers only title, path, and label terms; it is built on the first search that looks for fuzzy aliases and kept for later searches. A field's text is normalized the first time the legacy branch compares it, and only sources that hold a query term are compared. That last step still grows with the number of documents that contain a common term, which is what a substring comparison needs. Some work therefore moves into the search: in the profile the query itself took 233 ms against 29 ms, while index construction fell by about 800 ms. The scores, the order, and the fuzzy aliases do not change, so the adapter's build identity stays the same.

### Entry term sets are computed only for entries a query scores

Each prepared entry carried three term sets: the title's, the path's, and the body's. They were built for every publication at preparation. They are now computed from the entry's title, path, and search text when a query scores or returns that entry.

### Concept sidecars with any plain fields are reused

The concept sidecar cache stored a decoded sidecar only when every field was one the reader names. Every concept sidecar in this repository carries `bundleId`, `publicationProfile`, and `type`, which the reader does not name, so no sidecar was ever stored, and every query parsed the YAML of all 1,991 sidecars again.

A decoded sidecar is now stored when it is plain data: null, a boolean, a string, a finite number, an array, or an object with the default prototype or none, with no cycle. Such a value survives the V8 serializer unchanged. A sidecar that decodes to anything else, such as a YAML 1.1 timestamp that becomes a `Date`, or an alias cycle, is still not stored and is decoded again on each query. The parser build does not change. An entry holds what that parser decoded from the same bytes, so a release from before this decision that reads an entry stored by this one gets the value it would have decoded, and the reverse holds too.

### Parts kept, with their reason

| Part                                     | Why it still follows the repository                                                                                                                                                                                                         | Follow-up      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| The walk takes an `lstat` of every file  | A query process has no record of what changed since the last query. The stat stamp is that record. Only a change feed from a process that stays running, as ADR-0461 describes for the resident runtime, can replace it.                    | `pli_231e074e` |
| Every shard is read                      | The scan, impact analysis, and the ranker receive every source's reading, units, and analyzed fields. Corpus statistics, such as document frequencies and average field lengths, come from every document, so the ranker cannot take fewer. | `pli_c08d0481` |
| Every source's units are validated       | Units read from a shard are checked before use, and every unit is passed to impact analysis and freshness.                                                                                                                                  | `pli_c08d0481` |
| Impact analysis runs over the whole scan | It maps every current unit and evaluates every stored claim and relation to give each concept its freshness.                                                                                                                                | `pli_c08d0481` |
| Every publication is read                | The profile found this part, which ADR-0831 did not list. Each publication is opened with path safety checks and read whole, because its text is the body that is ranked.                                                                   | `pli_c08d0481` |
| Field analysis hashes each field         | The ranker cache is keyed by a hash of each field's text, so finding a stored analysis reads and hashes every field.                                                                                                                        | `pli_c08d0481` |
| Modules are loaded                       | This follows the size of the code, not of the repository.                                                                                                                                                                                   | None           |

The corpus follow-up has one aim: a query whose sources did not change reuses the prepared corpus, and a query after an edit prepares only the documents the edit touched. Without it, these parts stay proportional to the repository even though each one is cheap per document.

## Verification

- `packages/search-adapter-lexical-v2/test/term-postings.test.ts` shows that a term's postings are the weighted sum of its frequencies over sources, in source order; that exact and identifier frequencies stay separate; and that an absent term gives an empty list, assembled once.
- `packages/repository-knowledge/test/store-reader.test.ts` shows that a sidecar with plain fields the reader does not name is stored and then reused, and that a sidecar with an alias cycle or a YAML 1.1 timestamp is not stored and causes no write. Each of these mutations fails it: storing every value, dropping the cycle check, and dropping the prototype check.
- The existing query, historical publication, and cache tests pass unchanged.

The results are the same. Before and after builds answered 33 queries at limits of 5, 20, and 50, a query with a preferred document, and 12 queries without a ranker, on the same clone. All 112 result lists, 2,314 hits, and 12 empty lists are identical in order, score, and fields.

Before and after are measured with the built packages at `fa0406f4f` and `2b30957a3`, on two APFS clones of this repository at `fa0406f4f`, one per build. Each clone holds only caches its own build wrote; reading the other build's sidecar entries would hide the change. [The evidence](../../../../evidence/quality/knowledge-query-remaining-preparation.json) records each run's wall time, query time, CPU time, involuntary context switches, resident memory, bytes written, and load average. Runs alternate between the builds under `nice -n 10`, one process per run, at load averages from 18.2 to 47.7. Each run prepares and answers `preparation cache` with a limit of 5. Medians, with p95:

| Case                | Runs per build | CPU time p50 and p95, before → after | User CPU p50, before → after | Wall time p50 and p95, before → after | Query time p50, before → after |
| ------------------- | -------------: | ------------------------------------ | ---------------------------- | ------------------------------------- | ------------------------------ |
| Nothing changed     |             12 | 5.60 s, 6.39 s → 4.34 s, 5.29 s      | 4.05 s → 2.91 s              | 24.9 s, 29.6 s → 20.2 s, 38.3 s       | 34 ms → 313 ms                 |
| One document edited |              8 | 6.19 s, 6.84 s → 4.65 s, 6.12 s      | 4.43 s → 3.11 s              | 24.5 s, 34.7 s → 19.9 s, 31.0 s       | 26 ms → 216 ms                 |

The change used less CPU time in all 12 and all 8 pairs, and finished first in 9 of 12 and 6 of 8. CPU time fell by 22 percent when nothing changed and by 25 percent after an edit. Wall time follows competing work: across the 40 runs it correlates at 0.74 with involuntary context switches and at 0.23 with the load average. The two slowest runs when nothing changed are both after the change, at 38.3 s and 36.9 s, with 155,000 and 161,000 involuntary switches against a median near 130,000; their CPU times, 5.3 s and 4.6 s, are within the range of the other runs. Wall time p50 is lower but p95 is higher, so this measurement does not show the query finishing sooner under this load; it shows less work. Both builds write nothing when nothing changed and a median of 1.5 MB after an edit, and both return the same 5 hits. Resident memory is about the same, with medians of 253 MB and 265 MB.

Limits: built packages were measured, not the installed CLI; one repository at one size was measured; p95 over 12 or 8 runs is the largest or second largest value; the profiles were taken under the load of other agents, which inflates file system calls unevenly. The 1 second CLI target is not met: wall time stays near 20 seconds under this load, and CPU time near 4.3 seconds.
