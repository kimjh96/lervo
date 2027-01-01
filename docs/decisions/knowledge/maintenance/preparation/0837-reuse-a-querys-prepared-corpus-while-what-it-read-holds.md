# ADR-0837: Reuse a query's prepared corpus while what it read holds

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0833](0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md), [ADR-0499](../0499-reuse-content-bound-knowledge-preparation-projections.md) (a query that reuses its corpus skips the publication reads), [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md) ("No source text is stored in any query preparation cache": the stored corpus holds each publication's search text)
Amended by: [ADR-0839](0839-keep-a-querys-concept-and-publication-reads-across-edits.md) (the stored corpus and the edited case)
Amended by: [ADR-0840](0840-read-the-evidence-window-apart-from-a-querys-scan.md)
Amended by: [ADR-0906](0906-search-every-current-document.md) (every current document is in the corpus)
Amended by: [ADR-0988](0988-search-a-stored-inverted-index.md) (field hashing is gone), [ADR-0990](0990-prepare-only-what-an-edit-changed.md) (the edited case), [ADR-1043](1043-observe-a-reuse-checks-files-on-one-thread-beside-git.md) (how the check observes files)
Amended by: [ADR-1209](following/1209-follow-stored-knowledge-that-moved-in-a-query.md) (a stamp within the racy window stores a corpus that reads that file again, and stored knowledge that moved is followed)
Related: [ADR-0829](0829-reuse-an-unchanged-files-reading-across-query-processes.md), [ADR-0835](0835-walk-a-querys-repository-concurrently-in-recorded-order.md)

## Context

ADR-0833 kept five parts of query preparation that follow the size of the repository and left them to one follow-up, `pli_c08d0481`: every shard is read, every source's units are validated, impact analysis runs over the whole scan, every publication is read, and field analysis hashes each field. Each is cheap per document. Together they ran on every query, also when nothing had changed since the last one, because a query process had no record of what its earlier preparation was derived from.

## Decision

### A query reuses the corpus an earlier query prepared

The corpus is what preparation derives before ranking: coverage, sources skipped for budget, retention, the source snapshot and impact report identities, and one entry per publication with its hit, search text, and historical marker. A preparation that can observe all of its inputs exactly stores the corpus as two more caches in the ADR-0831 store:

- `corpus` holds the entries, each keyed by the SHA-256 of its V8 serialization. Equal entries are stored once.
- `corpus-witness` holds, in its header, everything the corpus was read from: the build, the scan inputs, the scan fingerprint, the stored-knowledge reads, the corpus fields other than entries, and the entry keys in order.

A query first reads only the witness. It reuses the corpus when all of these hold:

- **Build.** `queryPreparationBuild` in `packages/repository-knowledge/src/preparation-build.ts` digests the stat stamps of the files beside the preparation module. An installed CLI keeps its whole bundle there, so an upgrade or a rebuilt bundle gives another build. A workspace build keeps each package in its own directory, so there the build changes only when `@lervo/repository-knowledge` is built again; rebuilding a dependency such as `@lervo/project` alone does not change it.
- **Inputs.** The scan inputs digest covers the root, project, policy, generated paths, and supplemental sources.
- **Repository.** The scan fingerprint holds as ADR-0829 checks it: the Git revision and ignored paths, the lineage and decision taxonomy digests, every listing, nested working tree, and walked file's stat stamp, and each project skill package's hash. A stored fingerprint names no racy file, so the check hashes no file's content to settle a stamp.
- **Stored knowledge.** Every listing and stamp recorded under `.lervo/knowledge` and the structural concepts and bundles, and every publication outside the walk with the directories the walk did not list, is observed again unchanged.

Only then are the entries read. An entry the witness names but the store lost makes the query prepare the corpus again. On reuse the query skips the shard reads, unit validation, impact analysis, stored claim and concept reads, and publication reads. The ranker still prepares from the corpus, so field analysis still hashes each field.

### Reads beyond the walk are observed before they are read

`packages/repository-knowledge/src/query-corpus-preparation.ts` prepares the corpus and keeps to this order. `QueryReadRecorder` in `packages/repository-knowledge/src/query-read-observation.ts` lists and stamps the stored-knowledge roots before preparation reads them, and each publication outside the walk before it is read. A write after an observation therefore changes the next check instead of hiding behind it. A stamp within the racy window of its observation, or an entry that could not be observed, makes the record inexact, and an inexact record stores no corpus. The time of each observation is taken before its stat is asked for, from a clock the caller passes in, so a write that lands while the stat is pending still counts as recent.

### The reuse check and a fresh scan share one observation

`RepositoryScanObservations` in `packages/repository-knowledge/src/scan-observations.ts` holds the Git opening, listings, and stats of one preparation attempt. A check that misses leaves them there, and the scan that follows reads them instead of walking the repository a second time. A scan attempt that meets a change under it starts again with `again()`, which observes everything anew. An observation that failed is not kept. A Git opening from an injected observer is not kept either, so each call observes again. The check observes its files on one thread while Git lists the ignored paths ([ADR-1043](1043-observe-a-reuse-checks-files-on-one-thread-beside-git.md)).

### The corpus is stored last

The caches the preparation read are stored first, then the corpus entries, then the witness, and the witness only once every entry it names is stored. A failure part way leaves an older witness whose check fails, or no witness, never a witness that names entries the store lacks. The store keeps a shard whose entry keys did not move, which needs the stored corpus to be read before it is written. Both caches fall under the ADR-0831 bound of 128 MiB per projection. In the measured clone the entries take 16 MB and the witness 2.7 MB.

### The cost after an edit is accepted until edits prepare only what they touched

After an edit, preparation still reads, validates, analyzes, and reads every source and publication, as before this decision, and then stores the whole corpus for the next query. Storing it, and reading the stored corpus first, costs CPU time that before this decision was not spent. Since every walked file is stamped, any edit under the walk takes this path, including an edit to code. At the paired median the edited query used 182 ms more CPU time and the same wall time; see Verification.

The cost is accepted because the query after it, and every later one until the next edit, uses 2,034 ms less CPU time at the paired median. It is removed by `pli_6dcbd9c3`, under which a query after an edit prepares and stores only the documents the edit touched. That follow-up is done when its alternating pairs show the edited-query CPU time no higher than before this decision.

### Field hashing is kept

On a reused corpus, `rankerPrepare` took 98 ms of wall time and 137 ms of CPU time at the median of 8 attributed runs, and reading the ranker cache 106 ms and 142 ms. Removing the hashing needs a change to the ranker port contract so that a reused corpus can vouch for its fields without the ranker reading them. That is kept for `pli_f741316a`, with the other parts that stand between a query on an unchanged repository and the 1 second target.

### Parts ADR-0833 kept

| Part                                     | After this decision                                                                                                          | Follow-up      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Every shard is read                      | Not read when nothing changed. After an edit, read as before.                                                                | `pli_6dcbd9c3` |
| Every source's units are validated       | Not validated when nothing changed. After an edit, validated as before.                                                      | `pli_6dcbd9c3` |
| Impact analysis runs over the whole scan | Does not run when nothing changed. After an edit, runs as before.                                                            | `pli_6dcbd9c3` |
| Every publication is read                | Not read when nothing changed; each one's stamp is checked instead. After an edit, read as before.                           | `pli_6dcbd9c3` |
| Field analysis hashes each field         | Kept. The ranker reads and hashes every field of the reused corpus, 98 ms of wall time and 137 ms of CPU time at the median. | `pli_f741316a` |

## Verification

- `packages/repository-knowledge/test/prepared-corpus.test.ts` shows that a second query on an unchanged repository reuses the corpus, running neither impact analysis nor the stored concept reads, and answers three queries as a preparation with the cache disabled does. Each of these makes the next query prepare again, with the same answers, and the one after it reuse: an edit in place that keeps the size and modification time, a new document, a changed structural concept, a generated publication the walk does not read, a new file under `.lervo/knowledge`, other supplemental sources, and another build. It shows that no witness is stored while a walked file or a stored-knowledge file is within the racy window, and that a lost entry shard makes the query prepare the corpus again and store it whole.
- `packages/repository-knowledge/test/scan-observations.test.ts` shows that a scan after a missed check uses what the check observed and that the next check sees a change made after it; that a scan attempt meeting a change observes the repository anew; that a stamp is judged racy at the time its stat was asked for, so a write at that moment counts as recent; that a failed listing is observed again while a successful one is kept; and that only the default Git opening is kept.
- `packages/repository-knowledge/test/query-read-observation.test.ts` shows that stored knowledge and publications are judged racy by the clock the recorder is given, that a stored file written at the moment of its observation counts as recent, and that a stored file written after the record makes the reads not hold.
- Each of these 14 mutations fails a test: ignoring the build, the inputs, the stored-knowledge reads, or the scan fingerprint in the reuse check; skipping a lost entry; storing a corpus from inexact reads; keeping the observations in `again()`; taking a scan stat's time after the stat; keeping a failed observation; keeping an injected Git opening; reading `Date.now` in the recorder instead of its clock; taking a recorded stamp's time after the stat; leaving a record exact when one of its entries could not be observed; and judging a recorded read that cannot be observed again as holding. The first run left the inexact reads and both stat-time mutations alive, because the tests did not separate those decisions; the three tests that do were added before this decision was recorded. Review then found the last two alive; `packages/repository-knowledge/test/query-read-observation.test.ts` now catches both with an entry that exists but cannot be listed.
- The scan walk, scan reuse, file read cache, and Git scan opening tests pass unchanged.

The results are the same. In every measured run below, before and after builds returned the same hits in the same order, with the same scores and freshness.

[The measurement page](../../../../evidence/quality/knowledge-query-prepared-corpus.md) records the method and [the evidence](../../../../evidence/quality/knowledge-query-prepared-corpus.json) the summaries. Over 16 alternating pairs of each case, at one-minute load averages from 11.5 to 18.8:

| Case                | CPU p50 and p95, before → after         | Wall p50 and p95, before → after         | Pairs lower, CPU and wall | Paired median CPU difference |
| ------------------- | --------------------------------------- | ---------------------------------------- | ------------------------- | ---------------------------: |
| Nothing changed     | 2,934 ms, 3,906 ms → 883 ms, 1,031 ms   | 3,960 ms, 11,363 ms → 1,879 ms, 3,268 ms | 16 and 16 of 16           |                    −2,034 ms |
| One document edited | 3,117 ms, 4,363 ms → 3,337 ms, 3,976 ms | 4,706 ms, 14,778 ms → 5,137 ms, 9,717 ms | 4 and 9 of 16             |                      +182 ms |

ADR-0833 left its lazy postings to be measured again once this decision landed. Its measure, the median CPU time of preparation and the first 40 find replay queries in one process, fell from 8,491 ms before ADR-0833 to 4,938 ms with this decision's first candidate, lower in all 12 alternating pairs. The postings stay lazy. The reused corpus does not carry postings or term sets, so the first 40 queries still build them, 796 ms more than before ADR-0833 at the paired median.

Limits: built packages were measured, not the installed CLI; one repository at one size was measured; p95 over 16 or 12 runs is the largest value; medians are rounded to the millisecond; the replay was measured on the first candidate, which differs from this decision in a missed check's path, in the recorder's clock, in moving the Git revision's scan input into its own function, and in what `main` merged after `8822995f5`. The 1 second target is not met: on an unchanged repository the query still takes 1.9 s of wall time at the median. Of that, the fingerprint check took 693 ms of wall time, mostly its Git status process, and module loading 294 ms, at the median of 8 attributed runs. `pli_f741316a` takes up both.
