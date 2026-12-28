# ADR-1056: Look at a checkout through Lervo's own copy of its index

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0886](0886-bring-the-rules-for-editing-at-proven-writes-and-before-the-commit.md) (how a look reads the checkout; what it finds stays the same), [resident context socket](../../../../specifications/execution/stage-observation-and-performance/compact-terminal-context/resident-context-socket.md#hook-times) (a run's steps are also kept by the hooks beside it)
Related: [ADR-0908](0908-check-a-file-against-the-rules-held-when-it-was-written.md), [ADR-0936](0936-look-at-the-checkout-a-commit-runs-in.md)

## Context

A tool hook may take 200 ms at p95. On 2026-12-27 the installed product missed that, and more often beside other hooks: 8.5% of the answers with nothing beside them took longer, 24.9% beside one other hook, and 39.0% beside two.

Installed 0.107.0 keeps the steps of each tool hook's run. From 2026-12-27T20:45:45Z to the end of that UTC day, 11,510 tool hooks came with them; the steps of the day's other 69,576 are unknown. In the `knowledge` handler, which ran 632 of the 894 runs over 200 ms, one step grew most with the run: the look at the checkout (`knowledge_delivery/shell_writes`). It took under 1 ms per answer in runs up to 100 ms, 57 ms in runs of 100 to 200 ms, and 101 ms in longer ones: 69% and 30% of the time those runs took beyond the short ones. About 5 ms of it was CPU, so the hook waited for Git.

Git waits for the disk. To name the untracked files, `git status` reads every directory: 1,031 of them with 12,436 paths in the `lervo` checkout. Its cost follows the size of the checkout, not what changed.

Git can remember what each directory held, in its index (`core.untrackedCache`), and then reads only the directories that changed. The index and the settings of a checkout are the owner's, so Lervo cannot turn this on there.

## Decision

### A look reads through a copy of the index

Lervo keeps one copy of the checkout's index in `lervo/look-index/` of the checkout's Git directory, and gives it to `git status` with the cache turned on for that command only (`apps/cli/src/checkout-kept-index.ts`). The copy goes away with the checkout.

- **Its name is the state of the real index:** its inode, size, and two times. When the real index changed, the name fits no copy. The next look then removes the earlier copy and makes one, which Git fills during that same read.
- **Later looks only read it.** They take no lock and write nothing.
- **Its time is never later than what it describes.** Git reads a file or a directory again when it is as new as the index. A copy written later than its source would hide a file changed in the second the index was written. So the copy first carries the time of the real index, and once filled the second in which its read began.
- **It changes nothing of the owner's.** The real index and the settings stay as they are, no hook of the owner's runs for the copy, and a split index stays unsplit in the copy.

When there can be no copy, the look asks Git as before: the directory cannot be made or is a link, an earlier copy cannot be removed, the copy changed during the read, or Git could not read it. So copies never pile up. Nothing records why there was no copy; only the time of the step shows it. A read stopped at the one-second limit is not tried again, since its time is spent; it stays an unfinished look.

### A look asks Git only what it has to

- The check for a waiting merge runs beside the status, not after it.
- The end of the log of where `HEAD` has been, its last 16 KB, is read first. When every move there is older than the time asked about, no commit was made since, and Git is not asked. A log that is missing, still being written, or has a line without a time asks Git as before.

### A run's steps are kept by the hooks beside it

The hook-times files kept a run's steps by the run's own time, and the hooks beside it apart from them, so no installed record could say which step grows beside other hooks. Each run's steps now count under the number of hooks beside it, as `stagesBeside`, and `lervo terminal hook-times` shows both views.

## Measured effect

`lookAtCheckout` of `origin/main` and of this change, both from source, in turn in the same `lervo` checkout; 20 rounds with 1, 2, and 3 looks at once, at a load average of 39 on 10 cores. All looks finished, and the answers were the same in every round.

| Looks at once                  | n   | p50    | p95    | max    |
| ------------------------------ | --- | ------ | ------ | ------ |
| 1, before                      | 20  | 112 ms | 224 ms | 346 ms |
| 1, over a kept copy            | 20  | 52 ms  | 73 ms  | 102 ms |
| 1, first after an index change | 20  | 170 ms | 258 ms | 304 ms |
| 2, before                      | 40  | 137 ms | 250 ms | 338 ms |
| 2, over a kept copy            | 40  | 57 ms  | 79 ms  | 91 ms  |
| 2, first after an index change | 40  | 228 ms | 496 ms | 570 ms |
| 3, before                      | 60  | 178 ms | 339 ms | 355 ms |
| 3, over a kept copy            | 60  | 76 ms  | 110 ms | 128 ms |
| 3, first after an index change | 60  | 246 ms | 505 ms | 584 ms |

The first look after an index change is slower than before, because Git also fills the cache. From the order of index changes and possible looks in the transcripts of 2026-12-27 (17,981 calls, at most 8,315 looks), about 6,497 looks would read a kept copy and 1,818 would fill one. This counts the most looks there could be, not the looks that ran.

In 900 looks after random changes to 6 repositories, 734 of them over a kept copy, none differed from Git's own answer. That run used the same Git commands from a script, not this code.

The effect on the installed hook is unknown until a release has it: one installed day, by the hooks beside, against the figures under Context.

## Rejected alternatives

- **Turn the cache on in the checkout, or start Git's file watcher there.** Both change what the owner's Git does.
- **Leave out untracked files.** A new file is what a shell command most often writes.
- **Look after the tool ran.** Lervo installs no hook there, and it would add a look to each call.
- **Fill the copy after the answer.** The first look would then cost as much as before, but each index change would cost a second walk in the background, on a Mac that is already busy, and a hook that runs in its own process would have to outlive its answer.
- **Give the one-second limit more time.** It hides the cost.

## Consequences

- A checkout too large to be read and filled within one second gets an unfinished look after every index change, where a plain read might have finished.
- The copy takes the size of the index, about 1.5 MB in the `lervo` checkout, and shares its blocks where the file system can clone. Each checkout has one, removed with the checkout.
- Looks that start at once after an index change each fill a copy of their own, and the last one stays.
- A commit whose move of `HEAD` is written with a time before the first unproven write is not seen, as in ADR-0886.
- A hook-times day takes more room. The steps of a day were about 8 KB in the installed file, and up to three numbers of hooks beside can triple that. At the about 3,141 writes a day estimated there, one day's file costs about 90 MB of writes instead of about 40.

## Verification

- `apps/cli/test/checkout-kept-index.test.ts`: a look over one copy answers as Git without it after each kind of change; a changed index is copied again; a file rewritten at its size in the index's own second is seen; Git reads no directory again that did not change; the owner's index, hooks, and split index stay as they were, and the copy needs no part of a split index; no copy is added where an earlier one cannot be removed; a missing place, an unreadable copy, and a copy changed during the read give the plain answer; a stopped read is not repeated; leftovers go, and nothing is written or removed through a link.
- `apps/cli/test/checkout-changed-files.test.ts`: a commit behind many later moves of `HEAD` is named, and so is one when a line of the log has no time or is still being written.
- `apps/cli/test/terminal-hook-times.test.ts` and `apps/cli/test/terminal-hook-stage-times.test.ts`: steps are summed by the hooks beside over every server's file; a file from before the split counts as unknown.
