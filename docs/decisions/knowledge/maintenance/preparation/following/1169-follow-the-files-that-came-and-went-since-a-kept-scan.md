# ADR-1169: Follow the files that came and went since a kept scan

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1163](../1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (when a followed scan reads the whole repository)
Amends: [ADR-1043](../1043-observe-a-reuse-checks-files-on-one-thread-beside-git.md) (what the check is given for a path that is not there)
Amended by: [ADR-1185](1185-follow-the-files-that-came-and-went-in-a-query.md) (a query follows them too, and a generated file that a scan left out is no file that came)
Amended by: [ADR-1209](1209-follow-stored-knowledge-that-moved-in-a-query.md) (a moved decision taxonomy is followed)
Related: [ADR-0990](../0990-prepare-only-what-an-edit-changed.md), [ADR-0582](../../../../distribution/0582-reuse-one-repository-scan-across-an-upgrade-command.md)
Work record: `pli_d99e4f7a4d195a079b521df5`

## Context

ADR-1163 let an inspection and a lint follow a kept scan after an edit. One added, removed, or renamed file still made them scan the repository in full, so the CPU time of such a change grew with the repository: 2.5 s in this one and 4.1 s in one with twice the files.

The cause is what a scan keeps of a folder: a hash of its listing. A moved hash says that something came or went, and not what.

## Decision

A folder that may hold other paths is walked again by itself, with the scan's own walk (`packages/repository-knowledge/src/scan-path-changes.ts`). It is such a folder when:

- its listing moved;
- Git ignores a path in it that it did not ignore, or no longer ignores one. The kept fingerprint therefore holds the names of the ignored paths and not a hash of them;
- a folder in it became a working tree of its own, or is one no longer.

The walk goes into a folder that is new and stops at one the scan already had, which is judged by its own listing. A path of the earlier scan stands when its folder is still reached and was not walked again, or when the walk meets it there as the same kind of entry. So a folder that a file or a link replaced goes with everything below it.

`packages/repository-knowledge/src/found-scan-sources.ts` reads each file that came as a scan does: its bytes, its stat stamp, the generated header of a page, and its units. A link, an excluded name, and a file that is only listed become the sources a scan gives them. `KeptScanIndex.changed` puts these sources in their places, takes out those that went, and hashes only their groups. The order of the sources is the one a full scan gives.

### What still asks for a full scan

- A path that a move of a document names, now or as its earlier place. Two paths may then claim one identity, which fails a scan.
- A path that a generation recorded, and the manifest of a skill package that came. They decide more than their own source. A file that came or went in a verified package needs no check of its own: it moves the hash of the package, which is among the last cases below.
- More files, or more text, than the policy allows.
- A file that changed between its stat and its read, or that went after its folder was listed.
- A changed policy, document lineage, or skill package, and an edit that ADR-0990 leaves to a full scan, such as one of an image.

### A path that is not there

`everyListing` and `everyStat` in `packages/repository-knowledge/src/scan-observations.ts` give null for a path that is gone and do not keep that, where they failed before. A reuse check, which wants the same paths, still ends without an answer then. Any other failure ends the check as before.

### Failure and privacy

No event or failure code is added. A failure while following leads to the full scan, which meets it again and reports it. The kept fingerprint, which `packages/repository-knowledge/src/stored-scan-fingerprint.ts` writes and reads back, gains the names of ignored paths, in the ignored state folder that already holds the names of every scanned file.

## Measurements

The two clones of ADR-1163, 12,454 and 24,792 files. Each run was a new process that timed `scanConfiguredKeepingFiles` after one change of one TypeScript file. CPU time in ms, medians and ranges of three runs, both builds in turns, source bundles, load 35 to 52:

| Change  |  Files | Before                 | After                  |
| ------- | -----: | ---------------------- | ---------------------- |
| Added   | 12,454 | 2,453 (2,377 to 2,466) | 762 (753 to 795)       |
| Added   | 24,792 | 4,110 (3,881 to 4,166) | 1,127 (1,104 to 1,150) |
| Renamed | 12,454 | 2,263 (2,239 to 2,624) | 759 (722 to 770)       |
| Renamed | 24,792 | 4,106 (3,898 to 4,315) | 1,117 (1,076 to 1,175) |
| Removed | 12,454 | 2,452 (2,421 to 2,889) | 735 (725 to 761)       |
| Removed | 24,792 | 4,199 (3,980 to 4,555) | 1,082 (1,053 to 1,085) |
| Edited  | 12,454 | 718 (718 to 838)       | 748 (730 to 752)       |
| Edited  | 24,792 | 1,042 (1,026 to 1,066) | 1,058 (1,054 to 1,087) |

An edit costs what it did, within the spread. The time in an installed release is unknown.

## Limits

- What a followed scan still does for the whole repository, ADR-1163 lists. Its largest part, the listing of every folder and the stat of every file, is held by `pli_c72fbe3de88bed5af6e30aac`.
- The readings of files that came are not added to `file-reads` and `source-units`, so the next full scan reads them again, as ADR-1163 says of edited files.
- After going back to a release before this one, the first scan is a full one, since the kept forms have a new schema.

## Alternatives

- **Keep every listing.** It would name what came and went without a walk, but not what Git ignores, what is excluded, or what is another working tree. The walk decides these in one place.
- **Walk the whole repository and compare.** ADR-1163 measured the walk as a large part of what follows the repository.

## Verification

- `packages/repository-knowledge/test/scan-following-paths.test.ts` compares each followed scan with one that reads every file: all fields, keys, and orders, the three snapshot IDs, and each held text. Its scenes add, remove, rename, and replace files, folders, and links, change what Git ignores, and turn a folder into a working tree and back. It checks that only the groups of those paths are made again, and each case that must be scanned in full.
- Faults were planted in the source one at a time, and the tests of this decision run on each. The first run of 27 caught 21. Of the six it missed, three had no scene, two were hidden because the full scan used for the comparison failed first, and one was in a check that another check made needless. The three scenes were added, the two tests now ask for the followed scan alone, and the needless check is gone. A run of those five faults then caught all five.
- In 180 random steps of edits, additions, removals, renames, commits, and ignore rules in a scratch repository (three seeds), 159 scans were followed and 21 were full. None differed from a full scan.
