# ADR-1163: Follow the changes of a kept scan in an inspection

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1107](1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (how an inspection and a knowledge snapshot scan after an edit)
Amends: [ADR-1058](1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md) (how a lint that keeps its readings scans)
Amends: [ADR-0990](0990-prepare-only-what-an-edit-changed.md) (who patches a kept index, and what the index holds)
Amends: [ADR-1042](1042-make-a-snapshot-id-from-one-hash-per-group-of-sources.md) (a group's kept fields)
Amends: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md) (two more caches, `kept-scan` and `kept-scan-witness`)
Amends: [ADR-0835](0835-walk-a-querys-repository-concurrently-in-recorded-order.md) (names are ordered by the English collation, not by the locale of the process)
Amends: [ADR-0499](../0499-reuse-content-bound-knowledge-preparation-projections.md) (a lint and the scan of an inspection extract only the units of changed files)
Amends: [ADR-0500](../0500-avoid-duplicate-knowledge-cache-representations.md) (a scan that follows a kept one reads and hashes the files that changed, and an unchanged one only when its caller needs the text)
Amended by: [ADR-1169](following/1169-follow-the-files-that-came-and-went-since-a-kept-scan.md) (files that came and went are followed too)
Amended by: [ADR-1172](following/1172-ask-a-kept-scan-about-units-without-making-them.md) (the normalization check and the lint make no unit)
Amended by: [ADR-1174](following/1174-keep-a-full-scan-that-read-files-just-written.md) (a scan just after an edit is kept, and one with many changed files is made in full)
Amended by: [ADR-1177](following/1177-ask-for-execution-evidence-only-when-a-citation-needs-it.md) (a scan of a checkout with execution events is followed too)
Amended by: [ADR-1188](../cycle-observation/1188-follow-only-what-changed-in-the-residents-discovery.md) (the resident follows a kept scan too, and its run can abandon it)
Amended by: [ADR-1178](../../../foundation/1178-order-names-one-way-in-every-process.md) (every package and script puts names in this one order)
Related: [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md), [ADR-1043](1043-observe-a-reuse-checks-files-on-one-thread-beside-git.md), [ADR-1150](1150-answer-whether-structural-knowledge-is-current-without-making-it.md)
Work record: `pli_f2e5cb7a066c174fef950237`

## Context

ADR-1107 let an inspection take each unchanged file's reading and units from caches, and ADR-1150 made its plans follow only what changed. The scan itself still built every source again, checked and sorted every unit, and hashed all of them into the snapshot IDs. After an edit of one line it took 1.8 s of CPU time in this repository and 3.0 s in one with twice the files.

A query has not done that since ADR-0990: it keeps an index of the scan and makes only the edited files' groups again.

## Decision

`scanFollowingChanges` in `packages/repository-knowledge/src/scan-following-changes.ts` makes the scan of `scanConfiguredKeepingFiles`, `snapshotConfiguredKeepingFiles`, `scanInstructionsKeepingFiles`, and a `lervo knowledge lint` that keeps its readings (`packages/repository-knowledge/src/lint-scan.ts`). They share one kept scan.

- After a full scan it keeps the scan: its groups in `kept-scan`, and in `kept-scan-witness` the fingerprint of everything the scan read, the order of its sources, and the build and inputs that made it (`packages/repository-knowledge/src/kept-repository-scan.ts`).
- The next command observes each input again (ADR-0990). When only the bytes of included text files, which files there are, or the revision moved, it reads the files that changed or came, makes their groups again, and stores the moved groups and the witness.
- The text of an unchanged file is read only when the caller asks for it, as before, and must have the hash the kept source names. At the end the revision must still be the one the scan names.
- Units are read from the index when a caller first asks for them.

The result is the scan that reading every file gives, down to the order of its keys, because the written inventory follows that order. The index therefore keeps each source with its keys in the scan's order, the kind of each unit, and the group's digest in the content snapshot. A query's `scan-index` holds the same groups. An index of the schema before this one is not used, so the first query of a new CLI prepares in full, as it does with any new build.

The repository is scanned in full, as before, in every case ADR-0990 names except most files that came or went ([ADR-1169](following/1169-follow-the-files-that-came-and-went-since-a-kept-scan.md)), and also:

- when the scan is given execution events or verification results. Their window moves with each recorded event, and they are no part of the repository. Such a scan keeps nothing. Since [ADR-1177](following/1177-ask-for-execution-evidence-only-when-a-citation-needs-it.md) an inspection and `lervo knowledge lint` give it none.
- when a file cache of the full scan could not be stored. The scan is then not kept, so the next command tries that cache again.

### Two copies of one index

A query keeps `scan-index` for the snapshot its corpus was prepared from, and an inspection keeps `kept-scan`. One shared index would name one snapshot. After an edit between the two, whichever came second would find an index of another snapshot and read the whole repository. The second copy takes 14 MB in this repository. It replaces itself and does not grow with time.

### Failure and privacy

No event is added. A kept scan that cannot be read, that another build or other inputs made, or whose groups do not give the snapshot ID the witness names counts as absent. A failure with a code while following also leads to the full scan, which meets it again and reports it. When the groups cannot be stored, no witness is written, the earlier kept scan stays, and the cache is named as ADR-0838 says. The caches hold paths, hashes, sizes, and IDs, and no text.

## Measurements

Two clones of this repository: one with 12,454 files and 229,492 units, and one in which every file but the instruction files stood twice, 24,792 files and 446,262 units, with the policy's text budget raised to 512 MiB so that it could keep every text. Each run was a new process that timed `scanConfiguredKeepingFiles` after one edited line in one TypeScript file. CPU time in ms, checkout builds, both builds in turns, load 12 to 25:

| What runs                          |  Files | Before, median | Range          | After, median | Range          | Runs |
| ---------------------------------- | -----: | -------------: | -------------- | ------------: | -------------- | ---: |
| Scan after an edit                 | 12,454 |          1,798 | 1,628 to 1,972 |           602 | 564 to 668     |    5 |
| Scan after an edit                 | 24,792 |          2,992 | 2,835 to 3,008 |           831 | 806 to 871     |    5 |
| Full scan, which now also keeps it | 12,454 |          1,757 | 1,645 to 1,758 |         1,930 | 1,808 to 2,084 |    3 |
| Full scan, which now also keeps it | 24,792 |          2,956 | 2,907 to 2,969 |         3,212 | 3,116 to 3,215 |    3 |

A whole lint with kept readings after the same edit, both builds in turns, five runs each, load 19 to 35:

|  Files | Before, median | Range          | After, median | Range          |
| -----: | -------------: | -------------- | ------------: | -------------- |
| 12,454 |          3,356 | 2,986 to 3,689 |         2,332 | 2,264 to 2,586 |
| 24,792 |          6,269 | 5,360 to 8,609 |         4,333 | 3,810 to 4,604 |

The lint therefore still follows the repository, in what it does after the scan.

A full scan costs about 9 to 10% more. The kept scan takes 14.3 and 27.6 MB on the disk.

These are builds in a checkout. The time in an installed release is unknown.

## What still follows the size of the repository

- The listing of every folder and the stat of every file. In a profile of the larger clone they were the largest part of what is left. [Why every file is still looked at](#why-every-file-is-still-looked-at) gives the cost and the reason. It is a known defect, not an accepted cost, and `pli_c72fbe3de88bed5af6e30aac` stays open for it.
- The kept sources are read whole, and each document's kept facts are looked up.
- The normalization inspection and the lint asked for every unit after the scan, which took 0.22 s of CPU time in the smaller clone (one run). [ADR-1172](following/1172-ask-a-kept-scan-about-units-without-making-them.md) ended that.
- At the time of this decision an inspection of a checkout with execution events scanned in full. ADR-1177 (`pli_27c6736b718fa04f50780eeb`) ended that. A linked worktree of this repository had none, and its registered checkout had 65,740.

## Why every file is still looked at

Added 2027-01-01. A followed scan lists every folder and takes the stat of every file, although one file changed. Time in ms within three followed scans of each clone, medians with the lowest and highest:

| Part              | 12,454 files | 24,792 files  | For each added file |
| ----------------- | ------------ | ------------- | ------------------- |
| Listings          | 51 (46–52)   | 72 (67–76)    | about 1.7 µs        |
| Stat of each file | 95 (91–120)  | 168 (167–179) | about 5.9 µs        |

A scan that asked the file monitor what changed would not pay this. It was rejected, because silence of the monitor does not show that nothing changed (ADR-0499 says so of every watcher). On macOS, a write through a descriptor that stayed open was not reported until the descriptor was closed. The scan would give the earlier answer as the present one for as long as a program holds the file. The monitor reported all 200 of 200 writes that were closed, so only the open ones speak against it.

The stat shows such a write at once, and two tests hold that: one for the followed scan and one for a recorded lifecycle. It has a limit of its own. A write through a memory mapping changed no stat in the 6 seconds that were watched, until the program called `msync` or removed the mapping. A scan misses such a write until then.

This is opened again when a way is measured on macOS that reports every change without a look at each file, including a write through a descriptor that stays open. The installed release was not measured at two sizes, so its cost is unknown.

## Limits

- `file-reads` and `source-units` are not updated by a followed scan, so the next full scan reads the files again that were edited since the last one.
- A full scan of a file written less than two seconds before is not kept.
- After edits of many files the followed scan saves less: in Nari's runs in a clone of 12,561 files, 300 edited files took 1,361 instead of 2,613 ms of CPU time, and 3,000 took 4,293 instead of 4,638. The full scan after that, for an added file, took 3,033 instead of 1,913 ms, and 4,812 instead of 1,886 (one run each, load 35 to 50).
- Other names were still put in order by the locale of the process, also in generated documents. [ADR-1178](../../../foundation/1178-order-names-one-way-in-every-process.md) ended that.
- After going back to a release before this one, a record that one of the two caches could not be stored may show as `stopped_preparation_unread`, since that release does not know the name.

## Alternatives

- **Keep the finished answers instead of the scan.** The plans and the lint read more than the scan, so each would need a check of its own inputs.
- **Reuse the query's index.** See above.

## One order of names

A scan put its sources and units in the order of the process's locale, and a snapshot ID is made from that order. A terminal in one language and the resident, which has none set, gave the same files two IDs. A kept scan holds the order of the process that kept it, so a followed scan then differed from a full one for good. Nari reproduced it with Korean file names, and with ASCII ones in Czech and Danish.

`packages/name-order-contract/src/one-order.mjs` now gives one order to the scan, its units, and the keys of every hashed object, whatever the locale. It is the English collation, which a process without a locale used before, so IDs already recorded there stay. In a repository whose names another locale orders differently, the IDs that a process of that locale made change once.

## Verification

- `packages/repository-knowledge/test/scan-following-changes.test.ts` compares every followed scan with a scan that reads every file: all fields, keys, and orders, the three snapshot IDs, and each held text. It checks that only the edited files' groups are made again, each case that must be scanned in full, and that a write through a handle that stays open is seen.
- `packages/repository-knowledge/test/configured-scan-kept-files.test.ts`: the plans, the normalization inspection, and the lint give the same answers from a followed scan.
- `packages/repository-knowledge/test/stopped-preparation.test.ts`: groups that could not be stored are named and recorded, and a followed scan stores a file cache again that an earlier scan could not.
- Sixteen planted faults, each removing one guard or one kept value, each fail at least one of these tests. The first run caught fourteen; the texts of the revision and the retry of a file cache were then given a test.
