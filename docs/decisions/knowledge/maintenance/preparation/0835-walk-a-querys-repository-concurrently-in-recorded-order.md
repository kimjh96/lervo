# ADR-0835: Walk a query's repository concurrently in recorded order

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0833](0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md)
Amended by: [ADR-1043](1043-observe-a-reuse-checks-files-on-one-thread-beside-git.md) (the reuse check no longer uses the thread pool)
Amended by: [ADR-1163](1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (names are ordered by the English collation, not by the locale of the process)
Amended by: [ADR-1178](../../../foundation/1178-order-names-one-way-in-every-process.md) (names are compared with one named collation)
Related: [ADR-0825](../admission/0825-abandon-a-repository-observation-for-a-waiting-upgrade.md)

## Context

ADR-0833 kept the walk, which takes an `lstat` of every file, because a query process has no other record of what changed since the last query. It named a change feed from a process that stays running as the only replacement.

The resident context socket measured that feed. A watch kept current by file events must be drained before each read, by writing a marker file and waiting for its event, so that no change made just before the read is missed. On the Mac under load that round trip took 70 to 875 milliseconds, longer than walking every file. The socket's repository snapshot instead walks directories concurrently while recording files in the order a sequential walk would ([resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md), slice 2).

The query walk was still sequential. Each listing, `.git` probe, and `lstat` waited for the one before it, so under load the walk was mostly waiting.

## Decision

The scan walk lists each directory, probes each subdirectory for `.git`, and stats each file with all calls of one directory in flight at once. `walkRepositoryScanTree` in `packages/repository-knowledge/src/scan-walk.ts` returns its observations as steps in the order a sequential depth-first walk in sorted name order meets them. `readRepositoryKnowledgeSources` replays the steps in that order and records sources, retention candidates, the fingerprint, and the file count exactly as the sequential walk did.

- **Order.** Names are compared with `inOneOrder` of `@lervo/name-order-contract`, the same in every locale (ADR-1178). The first version used the default `Intl.Collator`, which follows the locale of the process.
- **Failures.** A failed listing, probe, or stat is a step, not a rejection. The scan reports the failure the sequential walk would have met first, after counting the files that walk would have counted before it. A vanished file is still `source_bytes_changed`, and a name that is not one path segment is still `knowledge_source_unsafe`.
- **File limit.** Once more files than `maxFiles` pass the walk's filters, the walk stats no further file and lists no further directory. The concurrent walk counts files as their calls finish, so at that point it cannot tell which file passed the limit in sorted order, or whether a failure earlier in that order came first. It then walks the tree again one entry at a time in sorted depth-first order, stopping at the first failure or at the first file past the limit, exactly where the sequential walk stopped. The scan reports that failure, or `knowledge_source_limit_exceeded`. Under the limit the concurrent walk observes the whole tree, so its steps already hold every failure in order and no second walk runs.
- **Abandonment.** The walk checks the scan's signal before each listing, so an abandoned scan lists no further directory (ADR-0825).
- **Bound.** The calls run on libuv's thread pool, a few at a time, and none holds a descriptor open between calls. The file steps held are bounded by the file limit. The listing steps, which hold each directory's entries, grow with the directories walked, as the sequential walk's listings did. A repository past the file limit pays for a concurrent walk up to the limit and then a sequential one.

Paths are joined as strings instead of resolved and relativized, since a listed name holds no separator.

The walk still follows the size of the repository. ADR-0833's follow-up for it is this decision; a change feed is not pursued while draining it costs more than the walk.

## Verification

- `packages/repository-knowledge/test/scan-walk.test.ts` slows the calls for names that sort first and shows that the steps still follow sorted depth-first order, including excluded, ignored, linked, nested, and filesystem-metadata entries, while a later name finished first. It shows that past the file limit the walk stops where a sequential walk stops and stats no further file, that a scan reports a vanished file sorting first over an unreadable directory that failed sooner, and that the file limit wins over a later failure. Two tests pass the limit with shallow files that finish first while a deep directory sorting before them is still listing: the scan reports that directory's `EACCES`, and a vanished file under it, as the sequential walk does.
- Collecting each directory's entries in completion order fails two tests: sorted depth-first order, and the failure a sequential walk meets first. The two tests that pass the file limit with shallow files still pass, since the second, sequential walk decides their result. Keeping the concurrent walk's steps past the file limit, without the second walk, fails three of the four tests that pass the limit: where the walk stops, the deep directory's `EACCES`, and the vanished file under it. The test where the file limit wins over a later failure still passes.
- The abandonment, scan reuse, scan budget, and Git-ignored scan tests pass unchanged.

The results are the same. On a clone of this repository at `2e02e9df5`, all 64 runs of the before and after builds gave the same digest of 9,351 source records, of the fingerprint's listings, nested working trees, and 9,349 file stamps in insertion order, of the coverage, and of the sources skipped for budget.

[The measurement page](../../../../evidence/quality/knowledge-query-concurrent-walk.md) records the method and [the evidence](../../../../evidence/quality/knowledge-query-concurrent-walk.json) each run. Over 32 pairs that took turns running first, at one-minute load averages from 23.2 to 32.7, the walk took 3,390 ms before and 2,040 ms after at the median, and 6,742 ms and 3,256 ms at p95. The whole call took 4,736 ms and 3,275 ms at the median, and 9,702 ms and 8,154 ms at p95. Process CPU time during the call fell from 1,123 ms to 786 ms at the median. The walk was faster in 28 pairs, the call in 22, and CPU time lower in 31.

The rest of the call, which runs the same code in both builds, took longer after the change in 22 of 32 pairs, by 199 ms at the median. A second set of 32 alternating pairs timed each part of the call apart. It did not show that increase: the rest took 740 ms before and 753 ms after at the median, was longer in 19 of 32 pairs by a median of 68 ms within a pair, and used the same CPU time, 158 ms and 155 ms. No part of it was longer in more than 22 pairs, and no part's median difference within a pair passed 21 ms. The rest is kept as it is, because its CPU time did not change and its wall time moved within the spread of the load. The same set shows where the walk's saving goes. The replay of the steps, which the sequential walk did while it waited for each call, takes 1,129 ms of wall time and 326 ms of CPU time at the median. The walk and the replay together took 3,821 ms before and 2,403 ms after at the median, and 7,399 ms and 3,783 ms at p95. Installed runs are not yet recorded.
