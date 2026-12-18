# ADR-0835: Walk a query's repository concurrently in recorded order

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0833](0833-prepare-a-query-from-its-own-terms-and-reusable-sidecars.md)
Related: [ADR-0825](../admission/0825-abandon-a-repository-observation-for-a-waiting-upgrade.md)

## Context

ADR-0833 kept the walk, which takes an `lstat` of every file, because a query process has no other record of what changed since the last query. It named a change feed from a process that stays running as the only replacement.

The resident context socket measured that feed. A watch kept current by file events must be drained before each read, by writing a marker file and waiting for its event, so that no change made just before the read is missed. On the Mac under load that round trip took 70 to 875 milliseconds, longer than walking every file. The socket's repository snapshot instead walks directories concurrently while recording files in the order a sequential walk would ([resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md), slice 2).

The query walk was still sequential. Each listing, `.git` probe, and `lstat` waited for the one before it, so under load the walk was mostly waiting.

## Decision

The scan walk lists each directory, probes each subdirectory for `.git`, and stats each file with all calls of one directory in flight at once. `walkRepositoryScanTree` in `packages/repository-knowledge/src/scan-walk.ts` returns its observations as steps in the order a sequential depth-first walk in sorted name order meets them. `readRepositoryKnowledgeSources` replays the steps in that order and records sources, retention candidates, the fingerprint, and the file count exactly as the sequential walk did.

- **Order.** Names are compared with one default `Intl.Collator`, which orders exactly as `localeCompare` without arguments.
- **Failures.** A failed listing, probe, or stat is a step, not a rejection. The scan reports the failure the sequential walk would have met first, after counting the files that walk would have counted before it. A vanished file is still `source_bytes_changed`, and a name that is not one path segment is still `knowledge_source_unsafe`.
- **File limit.** Once more files than `maxFiles` pass the walk's filters, the walk stats no further file and lists no further directory, and the scan fails with `knowledge_source_limit_exceeded`. A file the walk did not stat fails the scan the same way when the replay reaches it.
- **Abandonment.** The walk checks the scan's signal before each listing, so an abandoned scan lists no further directory (ADR-0825).
- **Bound.** The calls run on libuv's thread pool, a few at a time; none holds a descriptor open between calls, and the steps held are bounded by the file limit.

Paths are joined as strings instead of resolved and relativized, since a listed name holds no separator.

The walk still follows the size of the repository. ADR-0833's follow-up for it is this decision; a change feed is not pursued while draining it costs more than the walk.

## Verification

- `packages/repository-knowledge/test/scan-walk.test.ts` slows the calls for names that sort first and shows that the steps still follow sorted depth-first order, including excluded, ignored, linked, nested, and filesystem-metadata entries, while a later name finished first. It shows that past the file limit no further file is stat'ed, that a scan reports a vanished file sorting first over an unreadable directory that failed sooner, and that the file limit wins over a later failure.
- Recording steps in completion order fails three of the four tests.
- The abandonment, scan reuse, scan budget, and Git-ignored scan tests pass unchanged.

The results are the same. On a clone of this repository at `2e02e9df5`, all 24 runs of the before and after builds gave the same digest of 9,351 source records, of the fingerprint's listings, nested working trees, and 9,349 file stamps in insertion order, of the coverage, and of the sources skipped for budget.

[The measurement page](../../../../evidence/quality/knowledge-query-concurrent-walk.md) records the method and [the evidence](../../../../evidence/quality/knowledge-query-concurrent-walk.json) each run. Over 12 alternating pairs at a load average near 32, the walk took 4,238 ms before and 2,100 ms after at the median, and 13,928 ms and 4,531 ms at p95. Process CPU time during the call fell from 1,137 ms to 799 ms at the median. Both fell in all 12 pairs. Installed runs are not yet recorded.
