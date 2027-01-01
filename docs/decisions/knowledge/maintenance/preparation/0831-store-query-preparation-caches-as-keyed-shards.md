# ADR-0831: Store query preparation caches as keyed shards

Status: `accepted`
Decision date: 2026-12-18
Amends: [ADR-0499](../0499-reuse-content-bound-knowledge-preparation-projections.md), [ADR-0829](0829-reuse-an-unchanged-files-reading-across-query-processes.md)
Amends: [ADR-0498](../0498-prepare-fresh-knowledge-reads-in-order.md) ("every preparation reads current bytes": a file whose stamp matches is not read again), [ADR-0544](../../repository/source-intake/0544-observe-every-source-and-budget-only-retained-content.md) (nor read once to validate it)
Amends: [ADR-0500](../0500-avoid-duplicate-knowledge-cache-representations.md) (a stopped preparation keeps the readings its scan finished)
Amended by: [ADR-0833](0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md), [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md) (an unchanged cache is written again where a record says that a write of it failed), [ADR-0842](0842-keep-only-unit-identities-in-a-querys-source-unit-cache.md), [ADR-0843](0843-recall-a-keyed-sources-checked-projection-when-building-the-lexical-index.md), [ADR-0988](0988-search-a-stored-inverted-index.md)
Amended by: [ADR-0837](0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md) (the stored corpus holds each publication's search text)
Amended by: [ADR-0990](0990-prepare-only-what-an-edit-changed.md) (a stopped patch of the kept corpus keeps none of its readings)
Amended by: [ADR-1150](1150-answer-whether-structural-knowledge-is-current-without-making-it.md) (one more keyed cache, `concept-files`)
Amended by: [ADR-1163](1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (two more, `kept-scan` and `kept-scan-witness`)
Amended by: [ADR-1207](../../../operations/storage/file-events/1207-write-a-file-only-when-something-changed-and-keep-a-busy-one-open.md) (the shards of one write are written, marked, and swept several at a time)

## Context

`lervo knowledge query` keeps four rebuildable projections under `.lervo/state/knowledge/indexes/query-preparation/`: `file-reads`, `source-units`, `concept-sidecars`, and `ranker`. Each one was a single file. A query read every file whole, and when anything in a projection moved, it serialized and replaced the whole file.

In this repository, about 9,400 files, the files were about 66 MB (`file-reads`, mostly the decoded text of every admitted file), 46 MB (`source-units`), and 7 MB (`ranker`). Editing one document therefore meant rewriting about 120 MB, and every query deserialized all of it. That cost follows the size of the repository, not the change, which the owner rule on growth forbids. Under the load of several agents working at once, cache input and output was 15 to 25 percent of preparation.

## Decision

### Keyed projections

Each projection is a header and a list of `[key, value]` entries, where the key determines the value under that header:

| Projection         | Header                                 | Key                              | Value                                                                      |
| ------------------ | -------------------------------------- | -------------------------------- | -------------------------------------------------------------------------- |
| `file-reads`       | schema version                         | path and stat stamp              | byte count, content hash, why the bytes have no text, generated entrypoint |
| `source-units`     | schema version and extraction binding  | source identity and content hash | each unit's id, version id, and kind (ADR-0842)                            |
| `concept-sidecars` | parser build                           | sidecar path and content hash    | decoded sidecar                                                            |
| `ranker`           | adapter build and index segments build | hash of its source keys          | one inverted index segment (ADR-0988)                                      |

A projection whose entries did not change returns nothing to store, so an unchanged repository writes no cache. The exception is a cache with a record of a failed write ([ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md), item 4).

### Shards

A projection is stored as a manifest, `<name>.cache`, and up to 64 shards in `<name>.shards/`. An FNV-1a hash of the key places each entry in one shard. A shard file is named by the SHA-256 digest of its payload, and the manifest names the header, each shard's digest, and each shard's stored size. Every file keeps the existing envelope: a checksum line, a V8 payload bound to the runtime, mode `0600`, and atomic replacement.

A write keeps a stored shard without writing it again when the header serializes to the same bytes as the one read and the shard holds the same set of keys. Because a key determines its value, an unchanged key set means unchanged contents. Every other shard is written, up to 16 at a time, and then the manifest replaces the old one. An edit to one document therefore stores again only the shards that hold its keys.

After a manifest is written, shards it does not name are removed once they are more than 60 seconds old. A concurrent writer that has stored its shards but not yet replaced the manifest keeps them for that time. A shard a write keeps is in the same position: another writer that no longer names it may find it old and remove it. So before its manifest names a kept shard, a write sets the shard's modification time to the present, and a shard that is already gone is stored again like a shard whose keys moved.

One window remains: a sweep that has found a shard old and is about to remove it can still remove one that a writer has just marked. A read then loses that shard's entries, and the next write stores them again, as for a corrupt shard. Closing the window would need a lock between processes, which this cache does not otherwise need.

No file is forced to the disk. Until 2026-12-28 each shard was, one after another, which protected nothing: a shard or manifest that a power loss cuts short fails its checksum, reads as a miss, and is stored again. Once [ADR-1042](1042-make-a-snapshot-id-from-one-hash-per-group-of-sources.md) kept the scan index in shards, a full scan made about 71 of these waits instead of 10 to 13 and took about half a second longer. The shards of one write also share one check of their directory and one sweep of abandoned temporary files. [The measurements](../../../../evidence/quality/knowledge-query-combined-changes.md) hold both. `packages/repository-knowledge/src/preparation-cache-file.ts` stores the files and `packages/repository-knowledge/src/preparation-cache-shards.ts` decides which.

The 128 MiB storage bound covers the manifest and every shard it names. A projection over the bound is not stored and is reported as `preparation_cache_oversize`, as before.

### Reads and failures

A missing, corrupt, or foreign manifest is a miss for the whole projection. A shard that is missing, fails its checksum, or holds an entry that does not belong to it loses only its own entries. The next write stores them again. A failed or stopped preparation writes only the `file-reads` and `source-units` its scan finished, without pruning; see [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md).

A release from before this decision reads the new manifest as a foreign file, a miss, and prepares as if no cache existed. It does not remove the `.shards` directories, which stay until a release with this decision writes again.

### File readings hold no text

ADR-0829 stored the decoded text of every admitted file. `file-reads` now stores only a reading's verdict. When a file's stamp matches, the scan gets a source marked `deferred`: its byte count and content hash are known, and its text stays on disk. Snapshot and content identities leave the mark out, so they equal those of a full read.

The text of a deferred source is read only where it is needed: extracting units that the source-unit cache does not hold, reading a skill contract, or computing the unit of a source the retention budget releases. That read checks the bytes against the stored hash. When they differ, the cache forgets the verdict and the scan retries with a fresh read. A deferred source spends the retained-text budget as if its text were held, so retention decides exactly as it does after a full read.

This replaces ADR-0829's statement that entries hold file text. No source text is stored in any query preparation cache.

## Remaining cost

Cache input and output is now proportional to the change, but some preparation work still follows the size of the repository:

- the walk takes an `lstat` of every file;
- every shard is read;
- every source's units are validated;
- impact analysis runs over the whole scan;
- concept sidecars that carry fields the cache does not keep are decoded again;
- the lexical index is built again.

[ADR-0833](0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md) profiles each part. It stops decoding reusable sidecars again and stops building postings for the whole corpus, and it keeps the other parts with a stated reason.

## Verification

- `packages/repository-knowledge/test/preparation-cache-shards.test.ts` shows that:
  - a stored projection reads back as it was stored;
  - a write with unchanged keys replaces no shard file;
  - a new key stores exactly one new shard;
  - a header change stores every shard again;
  - a corrupt shard loses only its own entries, and the next write stores them again;
  - an unreferenced shard is removed only after its grace period;
  - every kept shard is marked as in use at the writer's time;
  - a kept shard that an overlapping writer's sweep removed is stored again, so the last manifest names only stored shards;
  - kept shards count toward the bound;
  - a manifest of another shape is a miss;
  - storing a projection forces no file to the disk;
  - a shard that could not be stored leaves the old manifest in place and is reported.
- Mutations of the store are each caught by one of these tests: always keeping a shard, keeping one across a header change, never keeping one, sweeping without the grace period, never sweeping, not marking a kept shard, checking a kept shard without marking it, treating a removed shard as kept, and leaving kept shards out of the bound.
- `packages/repository-knowledge/test/file-read-cache.test.ts` shows:
  - a scan with reused readings equals a full read;
  - no file text is read when the unit cache holds every unchanged source;
  - a wrong stored hash makes the scan read the file again;
  - a deferred source spends the retention budget as a held one does. Counting only held text in the budget fails this test.
- `packages/repository-knowledge/test/skill-contract-source-units.test.ts` shows that a skill contract whose readings and units the next process reuses keeps its skill units. Reusing the stored units of a deferred source that has skill descriptors fails this test.
- `packages/repository-knowledge/test/store-reader.test.ts` shows that sidecars the cache cannot keep cause no write.

Before and after are measured in one session with the built packages at `950c31074` and `d638b7e46`, on APFS clones of this repository at `4a7734408`, under the load of other agents at work. The clones hold 9,377 tracked files. Runs alternate between the two builds, and the measurement covers three cases:

- nothing changed;
- one document's modification time moved;
- one document's text changed.

[The evidence](../../../../evidence/quality/knowledge-query-preparation-shards.json) records each run's preparation time, the process's CPU time, how often the scheduler took the CPU from it, resident memory, cache bytes, and load average. Each case has 2 warm-up pairs and 10 recorded pairs, run with `nice -n 10` at load averages from 21.1 to 30.1. Bytes written again are counted in 3 further runs per case and build, as cache files whose inode changed; a kept shard that is only marked in use keeps its inode. Medians of the recorded runs, with p95 for time:

| Case                    | Cache bytes written, before → after | Cache on disk, before → after | Resident memory, before → after | CPU time p50 and p95, before → after | Preparation time p50 and p95, before → after |
| ----------------------- | ----------------------------------- | ----------------------------- | ------------------------------- | ------------------------------------ | -------------------------------------------- |
| Nothing changed         | 183 B → 0 B                         | 118.8 MB → 51.3 MB            | 450 MB → 330 MB                 | 4.9 s, 6.3 s → 4.7 s, 5.8 s          | 9.9 s, 21.3 s → 11.3 s, 20.3 s               |
| Modification time moved | 66.0 MB → 72 KB                     | 118.9 MB → 51.4 MB            | 522 MB → 261 MB                 | 5.9 s, 9.4 s → 5.4 s, 8.3 s          | 13.7 s, 61.2 s → 13.0 s, 59.4 s              |
| One document edited     | 119.0 MB → 2.8 MB                   | 119.0 MB → 55.0 MB            | 618 MB → 435 MB                 | 4.8 s, 5.9 s → 4.9 s, 5.5 s          | 7.3 s, 18.6 s → 10.5 s, 15.2 s               |

The bytes written now follow the change: before, moving one file's modification time rewrote the whole 66 MB file-read cache, and editing one document rewrote all four projections. Resident memory fell by 27 to 50 percent because no file text is held in the cache.

Preparation time is not shown to be faster. The change used less CPU time in 7, 9, and 5 of the 10 pairs and finished first in 5, 4, and 4. Its CPU time p95 is lower in every case, and so is its preparation time p95. Preparation time follows how often the process lost the CPU to other work: across the 60 recorded runs, it correlates at 0.94 with involuntary context switches and at 0.34 with the load average. The slowest run of each build in the second case is the same pair, at 61.2 s and 59.4 s, with about 240,000 involuntary switches each against a median near 130,000. An earlier measurement at `e25dfb303` showed a p95 of 51.3 s after against 34.2 s before when nothing changed; it recorded only wall time and load average, which cannot separate the change's work from competing work, and this measurement does not reproduce that tail. The time that remains is the work listed under Remaining cost.

Limits: built packages were measured, not the installed CLI; one repository at one size was measured, so the scaling claim rests on where the bytes moved, not on runs across sizes; p95 over 10 runs is the largest value; bytes written come from 3 runs per case; and cache on disk counts every cache file, including shards no manifest names, which a later write removes once they are older than the 60 second grace; consecutive edits less than a minute apart therefore leave a few such shards.
