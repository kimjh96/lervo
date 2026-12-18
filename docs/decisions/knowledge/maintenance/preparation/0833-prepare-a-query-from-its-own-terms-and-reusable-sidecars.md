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

The index now keeps the analyzed fields as they are. The first search that asks for a term assembles that term's postings from each source's field frequency maps and weights, and the index keeps them for every later search. A term no source holds is not kept, so terms that callers ask for cannot grow the index past the corpus vocabulary. A caller that sends many searches to one index, such as the find replay in `apps/cli/src/repository-health-prefetch.ts` with 40 cases, would keep paying one read of every field for each new term. So once the reads spent on a projection's terms would pass the cost of reading every field's frequencies once, the index builds every term's postings for that projection at once, as construction used to. Postings then cost at most about twice the cheaper of the two ways, for one search or for many.

The trigram table covers only title, path, and label terms; it is built on the first search that looks for fuzzy aliases and kept for later searches. A field's text is normalized the first time the legacy branch compares it and kept, and only sources that hold a query term are compared. That last step still grows with the number of documents that contain a common term, which is what a substring comparison needs. Some work therefore moves into the search: in the profile the query itself took 233 ms against 29 ms, while index construction fell by about 800 ms. The scores, the order, and the fuzzy aliases do not change, so the adapter's build identity stays the same.

### Entry term sets are computed only for entries a query scores

Each prepared entry carried three term sets: the title's, the path's, and the body's. They were built for every publication at preparation. They are now computed from the entry's title, path, and search text when a query first scores or returns that entry, and the prepared index keeps them, so an index that answers many queries reads each entry's text at most once, as preparation did.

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

- `packages/search-adapter-lexical-v2/test/term-postings.test.ts` shows that a term's postings are the weighted sum of its frequencies over sources, in source order; that exact and identifier frequencies stay separate; that an absent term gives an empty list and a known term the same list each time; that across 56 terms, 50 of them absent, the frequencies read stay within twice the corpus entries plus one pass over the fields, with the same postings a single-term read gives; that one term reads one frequency per field while that costs less than a full build; and that a term no source holds is not kept, so asking for it again reads the fields again.
- `packages/search-adapter-lexical-v2/test/indexer.test.ts` shows that the legacy branch finds a query term inside an upper-case word, which holds only on normalized text.
- `packages/repository-knowledge/test/query-evaluation.test.ts` shows that with a ranker a hit names only the query terms its title, path, or text holds, and that two queries read the text of the returned entry once and of an entry not returned never.
- `packages/repository-knowledge/test/store-reader.test.ts` shows that a sidecar with plain fields the reader does not name is stored and then reused; that a sidecar with an alias cycle, a YAML 1.1 timestamp, or a number that is not finite is not stored and causes no write; that a sidecar which names one value twice through an alias is stored; and that a caller changing a decoded value does not change the stored one.
- Each of these mutations fails a test: storing every value, dropping the cycle check, the prototype check, or the finite check, keeping a value on the path of its ancestors, storing the decoded value without a copy, comparing raw field text, naming every query term as matched, keeping no entry's term sets, reading the title as the body, never building every term's postings, always building them, keeping a term no source holds, answering an absent term after the full build by reading again, and dropping field weights.
- The existing query, historical publication, and cache tests pass unchanged.

The results are the same. Before and after builds answered 33 queries at limits of 5, 20, and 50, a query with a preferred document, and 12 queries without a ranker, on the same clone. All 112 result lists, 2,314 hits, and 12 empty lists are identical in order, score, and fields.

Before and after are measured with the built packages at `fa0406f4f` and `097feb90e`, on two APFS clones of this repository at `fa0406f4f`, one per build. Each build ran the find replay below six times on its own clone first, so every cache entry a build can store there is one it wrote; reading the other build's sidecar entries would hide the change. [The evidence](../../../../evidence/quality/knowledge-query-remaining-preparation.json) records each run's wall time, query time, CPU time, involuntary context switches, resident memory, bytes written, and load average. Runs alternate between the builds under `nice -n 10`, one process per run, at load averages from 22.9 to 40.6. Each run prepares and answers `preparation cache` with a limit of 5. Medians, with p95:

| Case                | Runs per build | CPU time p50 and p95, before → after | User CPU p50, before → after | Wall time p50 and p95, before → after | Query time p50, before → after |
| ------------------- | -------------: | ------------------------------------ | ---------------------------- | ------------------------------------- | ------------------------------ |
| Nothing changed     |             12 | 5.31 s, 5.96 s → 4.39 s, 4.78 s      | 3.67 s → 3.02 s              | 21.3 s, 47.4 s → 15.7 s, 24.1 s       | 30 ms → 214 ms                 |
| One document edited |              8 | 4.96 s, 5.81 s → 4.40 s, 5.00 s      | 3.55 s → 3.06 s              | 16.8 s, 31.4 s → 14.1 s, 28.6 s       | 24 ms → 138 ms                 |

The change used less CPU time in all 12 pairs when nothing changed and in 7 of 8 after an edit, and less user CPU time in all 20. In the eighth pair the two builds used 5.00 s each. It finished first in 9 of 12 and 7 of 8. CPU time fell by 17 percent when nothing changed and by 11 percent after an edit. Wall time follows competing work: across the 40 runs it correlates at 0.67 with involuntary context switches and at 0.18 with the load average, so the lower wall times show less work more than a faster query under this load. Both builds write nothing when nothing changed and a median of 1.4 MB after an edit, and both return the same 5 hits. Resident memory medians are 269 MB and 279 MB when nothing changed, and 246 MB and 304 MB after an edit.

An earlier candidate, `2b30957a3`, which assembled postings again on each search, was measured the same way at load averages from 18.2 to 47.7: CPU time 5.60 s → 4.34 s when nothing changed and 6.19 s → 4.65 s after an edit. The evidence keeps its summary.

A caller that sends many queries to one index was measured with the find replay of `apps/cli/src/repository-health-prefetch.ts`. One process prepares the index with the product ranker, answers the subjects of the 40 most recent commits that touch files outside `docs/` and `.changes/`, with their paths, at a limit of 8, and then answers the same 40 again. That caller sends the 40 once per process, so its cost is preparation plus the first 40 queries; the second pass only shows whether postings and term sets are kept. Six runs of each build alternated under `nice -n 10`, at load averages from 25.7 to 35.6, on the same two clones. That harness stopped its query clock after the second pass, so the first pass is the CPU time of both passes less the second pass's. Review `pli_87ed4abd` measured four more pairs at load averages from 19.7 to 29.5 with a harness that stops the first pass's clock before the second pass. Medians:

| Part                                | Before, 6 pairs | After, 6 pairs | Before, 4 pairs | After, 4 pairs |
| ----------------------------------- | --------------: | -------------: | --------------: | -------------: |
| Preparation CPU                     |        5,662 ms |       4,611 ms |        5,765 ms |       4,585 ms |
| First 40 queries, CPU               |        3,370 ms |       4,120 ms |        3,229 ms |       4,073 ms |
| Same 40 queries again, CPU          |        3,320 ms |       3,383 ms |        3,160 ms |       3,137 ms |
| Preparation and first 40, CPU       |        9,032 ms |       8,731 ms |        9,036 ms |       8,658 ms |
| Slowest query of the first 40, wall |          578 ms |       1,376 ms |          448 ms |       1,177 ms |

All runs returned the same paths for all 40 queries. Preparation does about 1.1 s less work and the first 40 queries about 0.75 to 0.84 s more, so preparation and the first 40 take 301 ms and 378 ms less at the median. That margin is small: preparation and the first 40 took less in 5 of 6 pairs and in 3 of 4, and more in the other two, by 275 ms and 1,026 ms. The second pass is within 2 percent of before, which shows that postings and term sets are kept. Counted in one run after the change, the first 40 queries asked for 248 exact terms and 4 identifier terms. Single-term assembly read 11,975 fields per term and took 74 ms in all. The full build of exact postings ran after 52 terms, over 613,692 entries, in 222 ms, and of identifier postings in 18 ms. The 59 returned entries hold 2.0 million characters; their term sets cost about 0.12 s, estimated from 0.70 s for all 1,981 entries by share of characters. About 0.3 to 0.4 s of the increase is not attributed to a part. The slowest query is the one that runs the full build. A single query asks for 8 to 21 terms, below the 52 at which the full build runs, so it keeps the whole preparation saving.

The increase in the first 40 queries is accepted. The replay runs in the background, preparation and the first 40 queries take less CPU time at the median of both sets of pairs, and a single query, the common case, keeps the whole preparation saving. It is measured again when `pli_c08d0481` lands, because a prepared corpus reused across processes carries postings and term sets with it. The measure is the median CPU time of preparation and the first 40 queries in one process, over alternating pairs; if it is then not lower than before this decision, the postings go back to being built at construction.

Limits: built packages were measured, not the installed CLI; one repository at one size was measured; p95 over 12 or 8 runs is the largest or second largest value; the profiles were taken under the load of other agents, which inflates file system calls unevenly. The 1 second CLI target is not met: wall time stays near 15 seconds under this load, and CPU time near 4.4 seconds.
