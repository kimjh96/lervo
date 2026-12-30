# ADR-0829: Reuse an unchanged file's reading across query processes

Status: `accepted`
Decision date: 2026-12-18
Amends: [ADR-0499](../0499-reuse-content-bound-knowledge-preparation-projections.md), [ADR-0500](../0500-avoid-duplicate-knowledge-cache-representations.md)
Amended by: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md), [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md)
Amended by: [ADR-1058](1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md) (`lervo knowledge lint` uses this cache too)
Amended by: [ADR-1107](1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (an inspection that plans without applying uses it too)
Related: [ADR-0582](../../../distribution/0582-reuse-one-repository-scan-across-an-upgrade-command.md), [ADR-0825](../admission/0825-abandon-a-repository-observation-for-a-waiting-upgrade.md)

## Context

`lervo knowledge query` prepares its index from a full repository scan. ADR-0499 made source-unit extraction, concept decoding, and lexical analysis reusable across processes, but kept one rule: every current source is read again, because "filesystem timestamps ... cannot establish currency". ADR-0582 later accepted a stat-stamp fingerprint (device, inode, mode, size, and nanosecond modification and change times, with a racy window) to reuse a whole scan, but only inside one command.

So every query process still opens, stats twice, reads, hashes, and decodes every admitted file. In this repository that is about 9,400 tracked files. On 0.101.1 at load average 12 on 10 CPUs, one `lervo knowledge query "CI"` took 13.77 s, and the file-read phase was about 43 percent of its CPU profile. At load average 22 to 29 the same query took 27 to 35 s. The cost follows the size of the repository, not what changed since the last query, which the owner rule on growth forbids.

## Decision

Query preparation keeps a fourth rebuildable projection, `file-reads`, beside the three of ADR-0499. Each entry holds one admitted file's repository path, its stat stamp, and its reading: byte count, content hash, and decoded text, or why the bytes have no text (`binary_content` or `invalid_utf8`).

1. The walk already takes an exact `lstat` of each file. When the stamp from that `lstat` equals the stamp stored for the same path, the stored reading stands in for the bytes, and the file is not opened.
2. Any other admitted file is read with the existing safety checks (no symbolic link, a regular file, the same size, and the same inode and modification time before and after the read). Its stamp comes from the stat taken after the read, so it describes the bytes that were read.
3. A reading is stored only once its file's last modification or change is more than two seconds older than the read, the same racy window as ADR-0582. An edit inside that window can keep every stamped field, so such a file is read again next time.
4. A reading never decides admission. Secret candidates, size limits, binary extensions, budget admission, and generated entrypoints are decided on every scan in the same order, whether the reading came from disk or from the cache. The classification of a source from its reading is the same function in both paths.
5. Only files the last scan attempt visited survive in the snapshot, so deleted, renamed, or newly racy files leave the cache. An unchanged inventory writes nothing.

The change time is the part of the stamp that makes this safe. A same-size edit with a restored modification time still moves the change time, so the file is read again. A file replaced by rename gets a new inode.

`preparationCache: "disabled"` reads every file, as before. Planning, migration, lint, and write-authoritative scans do not pass this cache and keep full reads. This changes ADR-0499's rule that every current source is read in a query, and ADR-0500's statement that no raw source bodies are cached.

## State, privacy, retention, and failures

The file is `.lervo/state/knowledge/indexes/query-preparation/file-reads.cache`, written by the existing preparation cache adapter: a SHA-256 checksum line, a V8-serialized envelope bound to the Node, Unicode, and ICU runtime, mode `0600`, atomic replacement, and the 128 MiB storage backstop. A snapshot above the backstop is not written, and the next query reads every file, as before this decision. It is retained as `rebuildable_cache` under the existing `knowledge/indexes/` route.

The entries do hold the text of admitted files. These are files of the same checkout, under the ignored `.lervo/state/` directory, readable only by the owner. Secret candidates are never read, so they are never stored. The file is a local projection, not evidence, and nothing outside this host reads it.

A missing, corrupt, foreign-schema, foreign-runtime, or malformed cache, including a duplicate path or a bad content hash in any entry, is a miss for every file: each file is read as it would be without the cache. A scan that fails or is abandoned keeps what it read without pruning, and a preparation stopped after its scan keeps that scan's readings; see [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md).

`RepositoryFileReadCache.statistics` counts readings reused and files read in one preparation. It is a diagnostic counter, not an event or an evidence level.

## Verification

`packages/repository-knowledge/test/file-read-cache.test.ts` writes the cache as one process leaves it and loads it as the next one does. It shows that:

- a scan with the loaded cache calls the file reader for no unchanged file, and its result equals a full read;
- a same-size edit whose modification time was restored exactly is read again, and the scan equals a full read;
- a file inside the racy window is not stored;
- a deleted file leaves the cache and a new file is read;
- every malformed or foreign cache reads every file again.

Removing the change time from the stamp, the racy check, the pruning, the content-hash check, or the duplicate-path check each makes one of these tests fail. `packages/repository-context/test/repository-knowledge-cache.test.ts` compares cached and disabled query results with a corrupt `file-reads.cache`.

The installed build is measured with 10 runs of `lervo knowledge query "CI"` in this repository, idle and under load, before and after, with p95 reported against the 1 s CLI target.
