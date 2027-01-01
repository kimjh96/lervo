# ADR-1042: Make a snapshot id from one hash per group of sources

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0990](0990-prepare-only-what-an-edit-changed.md) (how the kept index holds a scan's identities, and the hash over all of them)
Amends: [ADR-0842](0842-keep-only-unit-identities-in-a-querys-source-unit-cache.md) (the snapshot ids no longer hash every unit version in one order)
Amended by: [ADR-1163](1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (what an entry holds, and an inspection that uses it)
Related: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md), [ADR-0934](0934-plan-structural-knowledge-from-the-repository-alone.md), [ADR-0724](../../repository/layout/0724-cite-what-the-index-shows-not-every-file-unit.md)

## Context

A snapshot id was one hash over every source and every unit version of a scan. ADR-0990 let a query after an edit read only the edited files, but the id of the new snapshot still needed all of them: the query copied and hashed the columns of the whole repository, and hashed the publication snapshot whole. It then stored the whole index again. At ten times the size of this repository the index was 164.6 MB, above the 128 MiB a projection may take, so it was not stored and every query after an edit would have scanned in full.

The cost followed the repository because the id was defined that way. No cache removes it.

## Decision

### An id is a hash of group hashes

`packages/repository-knowledge/src/snapshot-groups.ts` owns the definition:

- A source belongs to the group named by the first two hexadecimal digits of the SHA-256 of its path, so there are at most 256 groups. An edit keeps the path, and so the group. A unit belongs to its source's group.
- A group's digest covers its sources' canonical JSON and its unit versions, in the scan's order.
- The id covers the scheme number, 2, and each group's name and digest, sorted by name.

The snapshot id and the content snapshot id (`packages/repository-knowledge/src/scan-snapshot-ids.ts`) and the publication snapshot id (`packages/repository-knowledge/src/publication-snapshot.ts`) are all made this way.

### The kept index is kept by group

`packages/repository-knowledge/src/kept-scan-index.ts` holds the index as one entry per group. `packages/repository-knowledge/src/kept-scan-group.ts` owns what an entry holds: the group's digests, its sources, and its units as byte columns. An edit reads and hashes only the groups of the edited sources. An index that does not give the snapshot id the corpus names, for example because a group could not be read, is not used, and the query scans in full.

Entries are keyed by their digests and the header never changes, so storing the index writes again only the shards that hold a moved group.

### An id of the old scheme names no current snapshot

A compiled bundle names its scheme in `sourceSnapshotScheme`. A bundle that names another scheme, or none, is stale (`packages/repository-knowledge/src/concept-freshness.ts`). A generation manifest (`packages/repository-knowledge/src/generated-output-lint.ts`) and a normalization candidate (`packages/repository-knowledge/src/document-normalization.ts`) are current only when they hold the id of now.

Until 2026-12-30 ids of scheme 1 were made again to compare with, so that nothing read as stale only because the definition changed. That reading is gone. On that day the 8 registered repositories and their 8 store views held no bundle, manifest, or candidate that was current by an old id alone. The day before, one candidate was.

A kept index of schema 1 is not used. A stored corpus belongs to one build, so a new CLI prepares once in full anyway.

## Alternatives

- **A folder per group.** Folders differ widely in size, and one folder can hold most of a repository.
- **A tree of hashes with more levels.** An edit would hash less than 1/256 of the repository. At ten times this repository's size an edited group already takes about 10 ms, so a second level is not needed yet.
- **Keep the old definition and cache the state of the hash.** A hash resumes only from its end, so an edit near the start hashes nearly everything.

## Verification

- `packages/repository-knowledge/test/kept-scan-index.test.ts` checks that an edit moves only its own group, that the replaced index equals the index of a full scan, and that the content and publication ids stay when only the revision moves, also in a group that holds both. It also holds the scan, content, and publication ids scheme 2 gave one scan when it was defined, so a change of what an id covers fails until the scheme moves with it.
- `packages/repository-knowledge/test/patched-corpus.test.ts`, `concept-publication-lint.test.ts`, and `document-normalization-stale-selection.test.ts` in the same folder check each stored thing: it is current until a source moves, and one that names another scheme or snapshot is stale.
- When the decision was made, ten planted faults each failed `kept-scan-index.test.ts`: the units, the sources, the scheme, or the group names left out of an id; groups of another size; a revision's source or unit kept in the content id; and a revision or inner units kept in the publication id.
- [The measurements](../../../../evidence/quality/knowledge-query-after-an-edit.md#ids-made-of-group-hashes) compare each part at this repository's size and at ten times it, and built CLIs at this size.

## Limits

- The number of groups is fixed, so one group grows with the repository: an edit costs 1/256 of it per edited source's group. An edit of files in every group costs the whole.
- A full scan makes its ids and its index with more work than before: about 140 ms more CPU time for this repository when that part runs alone. Eight pairs of queries that scanned in full showed no difference beyond their spread, but sixteen later pairs took about half a second longer, because each shard of the index was forced to the disk. [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md) no longer does that, and [sixteen pairs at each of two sizes](../../../../evidence/quality/knowledge-query-combined-changes.md#final-against-before) then showed no difference in wall time.
- Finding the units of moved versions among kept ones, checking every file's stat, and reading the stored corpus and index still follow the repository. [ADR-1043](1043-observe-a-reuse-checks-files-on-one-thread-beside-git.md) covers the check and the reading.
- An older CLI reads a bundle of scheme 2 as stale.
- A repository last compiled before 0.110.0 reads its index as stale until its next compile, which can be weeks away. One compile rewrites its bundle and manifest.
- Ids already written in evidence and events stay as they are. An id of scheme 1 and one of scheme 2 cannot be compared.
