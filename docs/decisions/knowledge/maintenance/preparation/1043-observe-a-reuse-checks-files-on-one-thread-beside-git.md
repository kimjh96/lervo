# ADR-1043: Observe a reuse check's files on one thread beside Git

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0837](0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md) (how and in what order the reuse check observes files)
Amends: [ADR-0835](0835-walk-a-querys-repository-concurrently-in-recorded-order.md) (its thread pool stays for a scan's walk, not for the check)
Amends: [ADR-0825](../admission/0825-abandon-a-repository-observation-for-a-waiting-upgrade.md) (the reuse check sees an abort after every 256 paths, not at each file stamp)
Amended by: [ADR-1169](following/1169-follow-the-files-that-came-and-went-since-a-kept-scan.md) (a path that is not there gives null, for the scan that follows what came and went)
Related: [ADR-0988](0988-search-a-stored-inverted-index.md), [ADR-0990](0990-prepare-only-what-an-edit-changed.md)

## Context

A query over a repository in which nothing changed still lists every directory, reads the stat of every file, and decodes the whole stored corpus. ADR-0988 and ADR-0990 left both costs open.

Measured apart, the check is the larger one: 334 of the CPU milliseconds of a query over 11,009 files, against 55 for the corpus. Most of the check was not the file system's work. The stats of 11,009 files took 185 ms of CPU time as promises over the thread pool and 40 ms as plain calls on one thread, because each promise and each hop between threads costs more than a stat whose metadata is cached. The check also waited for Git to list its ignored paths before it looked at any file, although neither needs the other.

## Decision

### The check observes on one thread

`everyListing` and `everyStat` in `packages/repository-knowledge/src/scan-observations.ts` observe many paths with synchronous calls, in order. After every 256 paths, about a millisecond of work when the metadata is cached, other work gets a turn and an abort is seen. Each observation is kept as before, so the scan that follows a missed check still reads it, and one that failed or is not there is observed again. A stat's time is still taken before its call.

A scan's own walk keeps the thread pool of ADR-0835. It observes what the check did not, often for the first time.

### Files a stamp cannot vouch for are read in groups

A file that the scan read and that was written just before its stat was taken is compared by its bytes, as before. `packages/repository-knowledge/src/scan-moved-files.ts` reads 64 of them at once. A repository just written or checked out has only such files, so reading them one after another would make its check slower than before this decision. Reading all of them at once would hold every file's bytes together.

A check again in one process over 4,000 files of 4 KB, all just written, took these milliseconds. Each number is the median of nine checks, and the three versions ran in turns:

| Round | Before this decision | One after another | 64 at once |
| ----- | -------------------- | ----------------- | ---------- |
| 1     | 318                  | 253               | 145        |
| 2     | 280                  | 474               | 109        |
| 3     | 634                  | 352               | 144        |

In the reviewer's three rounds before this change, one after another took 845, 698, and 713 ms against 339, 437, and 383.

### The check runs while Git answers

`packages/repository-knowledge/src/scan-fingerprint.ts` observes the walk's inputs while Git lists the ignored paths in its own process. Both end before the check returns, whatever either finds, so nothing is still reading when a scan starts. The revision is still observed before any file, and every part must still hold. Each observation stands for its own moment, as before; the order between the ignored paths and the files was never part of the promise.

### The check still looks at every file

Its cost still follows the number of files, now at about 4 microseconds each. Leaving a file out would trust that it did not change without looking. A change feed would remove the cost, but ADR-0835 measured 70 to 875 ms to drain one under load, which is more than the whole check.

### The stored corpus is still read whole

Ranking needs a record of every document. Two ways to make the read cheaper were measured and not taken:

- **Read the shards at once.** It saves about 10 ms of wall time on the large repository and costs about as much more CPU time.
- **Decode a document's text only when a result needs it.** All decoding takes 10 to 11 ms on the large repository, so no more than that can be saved. The text would have to stay undecoded across three packages.

## Alternatives

- **Callbacks over the thread pool.** They remove the promises but keep the hops: 119 ms of CPU time for the stats against 40.
- **Worker threads.** They add their own start and copying to work that takes about 75 ms on one thread.

## Verification

- `packages/repository-knowledge/test/scan-observations.test.ts` checks that many paths are observed in order and kept for the scan, that missing paths are named and only they are observed again, that other work gets a turn and an abort is seen, that a stat's time comes before the stat, that a file with the same stamp but other bytes counts as changed, in the first group read and in the last, that an abort during one group leaves the next unread, and that the walk ends before a failed or changed Git answer is reported.
- Eleven planted faults each fail it or `scan-reuse.test.ts` in the same folder: no turn for other work, no look at the abort, observations not kept, the time taken after the stat, ignored paths or listings not compared, a walk left running, bytes never read, only the first group read, later groups trusted unread, and no look at the abort between groups.
- [The measurements](../../../../evidence/quality/knowledge-query-unchanged-check.md), with every run in `docs/evidence/quality/knowledge-query-unchanged-check.json`, compare built CLIs at two sizes. Over an unchanged repository a query used less CPU time in all 48 pairs, 125 ms and 119 ms less at the paired median, and less wall time in 41 of them. Every pair gave the same results.

## Limits

- The cost of an unchanged query still grows with the repository, through the check and the corpus.
- When file metadata is not in memory, one thread waits for each call alone. On the first touch of a fresh clone the check's files took about 35 ms more wall time than over the thread pool, with less than half the CPU time. A slow or network disk was not measured, and there the wait would be longer.
- One call that hangs holds the process until it returns; a deadline is seen only after it.
- The built CLI was measured, not the installed one.
