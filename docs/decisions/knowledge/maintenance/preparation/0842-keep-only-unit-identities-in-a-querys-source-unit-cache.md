# ADR-0842: Keep only unit identities in a query's source-unit cache

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md), [ADR-0499](../0499-reuse-content-bound-knowledge-preparation-projections.md) (what a source-unit record holds)
Amended by: [ADR-0990](0990-prepare-only-what-an-edit-changed.md) (impact analysis takes the units it looks up, not the whole scan)
Amended by: [ADR-1042](1042-make-a-snapshot-id-from-one-hash-per-group-of-sources.md) (the snapshot ids are made of one hash per group)
Amended by: [ADR-1058](1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md) (`lervo knowledge lint` takes its units from this cache too, not only a query)
Amended by: [ADR-1107](1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (the structural plans of `lervo terminal status` take these identities too)
Related: [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md), [ADR-0839](0839-keep-a-querys-concept-and-publication-reads-across-edits.md)

## Context

ADR-0839 keeps a query's concept and publication reads across an edit, so a query after a one-document edit no longer reads every concept again. Its scan still read every `source-units` shard, decoded every stored unit whole, and checked each one: its id, version, kind, locator, range, title, and the rest. On this repository, about 9,400 files, the shards were 49,014,754 bytes, and deserializing them took 161 to 169 ms of each edited query.

A query reads four fields of a unit, and no more:

- `unitId` and `unitVersionId`, for the scan's snapshot ids, the publication snapshot, and impact analysis.
- `sourceId`, to group units by source.
- `unitKind`, for the file unit of each source in the publication snapshot.

No other part of a query reads a unit's locator, range, title, or details. Every other scan, such as compile, lint, migrate, and apply, extracts its units through the in-process memo and never reads this cache.

The scan also sorted the units with `localeCompare`. Over about 174,000 units, that sort took 181 to 224 ms of an edited query.

## Decision

### The cache keeps each unit's identity

A `source-units` entry now holds, for each unit of the source, its id, its version id, and its kind, and nothing else. The schema version is now 3, so an entry stored under schema 2 is a miss and is extracted again. An entry loads only when every unit has exactly those three parts, the id matches `unit_` and the version id `uv_` followed by 24 lowercase hexadecimal digits, and the kind is one the extractor makes. The check that a stored range ends within the source's bytes is gone, because no range is stored.

A source the cache serves gives the scan `RepositorySourceUnitIdentity` values: the id, the version id, and the kind it stored, with the source's own `sourceId`. A source the scan extracts in the same query gives whole units, as before. A scan whose units come from the cache is typed `RepositoryKnowledgeScan<RepositorySourceUnitIdentity>`, and impact analysis and the publication snapshot take that type, so a query cannot read a field the cache does not hold.

The details are not split into a second cache. Nothing in a query reads them, and every other path extracts units through the memo.

### Only a query's preparation gives a scan the cache

The cache is no longer a field of the general scan input. `scanRepositoryKnowledgeFingerprinted` takes where its units come from as a separate argument, `ScanUnitSupply`, and only query preparation passes the cache. Every other scan uses `memoizedScanUnits`, which extracts whole units through the memo. A whole-unit scan cannot be handed identity-only units by mistake.

### Units sort by code units

The scan now orders units by comparing `sourceId`, then `unitId`, by code units instead of `localeCompare`. Both are a fixed prefix followed by lowercase hexadecimal digits, and for such strings code-unit order is the order the locale comparison gave. The scan's snapshot id and content snapshot id, which hashed the unit versions in that order, stayed the same. Since [ADR-1042](1042-make-a-snapshot-id-from-one-hash-per-group-of-sources.md) they hash them in that order within each group.

## Verification

- `packages/repository-knowledge/test/source-unit-cache.test.ts` checks that the stored cache holds no unit details and exactly three parts per unit, that a scan served by the cache gives units of exactly four fields with the same snapshot ids as a scan without it, and that an entry of schema 2, or one with more parts than three, is a miss.
- `packages/repository-knowledge/test/scanner-unit-order.test.ts` scans a repository of more than 80 units, with Korean text, symbols, and configuration keys, and checks that every id is a prefix and hexadecimal digits and that the scan's order is the order `localeCompare` gives.
- The scan tests that took the cache through the general input, including `file-read-cache`, `skill-contract-source-units`, `scan-budget`, `scan-retention`, `scan-observations`, and `scanner-units-abort`, now pass it as the scan's unit supply and compare unit identities.
- Four mutations each fail at least one of these tests: sorting without comparing unit ids, loading an entry with three or more parts, serving a stored unit with a locator, and storing unit details.
- Built CLIs of `5dc339738` and of this change ran in 12 alternating pairs on one clone of this repository, as [the measurements](../../../../evidence/quality/knowledge-query-unit-identities.md) record. After a one-document edit, CPU time was 3,810 ms at p50 and 4,024 ms at p95 instead of 4,185 ms and 4,533 ms, lower in 11 of 12 pairs. On an unchanged repository, which reuses the prepared corpus and reads no source-units shard, the paired median differed by −5.2 ms. Within each round every run gave the same answer, and both builds prepared again in every edited run and in no unchanged run. The `source-units` shards were 14,728,061 bytes instead of 49,014,754.

## Limits

The built CLI was measured, not the installed CLI; installed runs are recorded after a release carries this decision. One repository at one size was measured, under load. The first query after upgrading extracts every source again, because schema 2 entries are misses; on this repository that first query used 14,765 ms of CPU time.
