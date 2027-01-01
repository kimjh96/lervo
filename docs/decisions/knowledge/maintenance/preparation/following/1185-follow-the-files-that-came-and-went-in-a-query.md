# ADR-1185: Follow the files that came and went in a query

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0990](../0990-prepare-only-what-an-edit-changed.md) (which changes a query patches)
Amends: [ADR-0839](../0839-keep-a-querys-concept-and-publication-reads-across-edits.md) (the witness names every concept read, also one without a publication)
Amends: [ADR-1169](1169-follow-the-files-that-came-and-went-since-a-kept-scan.md) (a generated file that a scan left out is no file that came)
Amends: [ADR-1174](1174-keep-a-full-scan-that-read-files-just-written.md) (a query has no limit of changed files)
Amended by: [ADR-1209](1209-follow-stored-knowledge-that-moved-in-a-query.md) (stored knowledge that moved, and a full preparation that read a file just written)
Related: [ADR-0906](../0906-search-every-current-document.md), [ADR-1042](../1042-make-a-snapshot-id-from-one-hash-per-group-of-sources.md)
Work record: `pli_cb490f32abc552f499324b80`

## Context

ADR-0990 lets a query patch its kept corpus after an edit. One added, removed, or renamed file still made it prepare the repository in full: 2.9 s of CPU time in this repository and 5.5 s in one with twice the files. ADR-1169 ended this for inspections, but a query kept neither the paths its scan had found nor the concepts that had no publication, so it could not tell what a path that came or went changed.

## Decision

A query follows the paths that came and went as ADR-1169 does, with the same modules: `packages/repository-knowledge/src/scan-path-changes.ts` says which paths moved and `packages/repository-knowledge/src/found-scan-sources.ts` reads those that came.

### What the witness keeps for it

`packages/repository-knowledge/src/corpus-scan-facts.ts` owns what a patch needs of the earlier scan beside its index and fingerprint, each a list of exceptions:

- the generated files the scan left out;
- the links and excluded names it has a source of;
- the current documents without searchable text;
- the concepts whose registration yielded to another current document (ADR-0906).

The witness keeps the observation of stored knowledge apart from that of the publications beyond the walk, which `packages/repository-knowledge/src/corpus-read-observer.ts` records, because only the publications can be read again by themselves.

The witness also names every concept read in order, with no judgment for one that had no publication. When the document of such a concept comes back, the concept is judged as a full preparation would judge it.

### How the corpus is patched

- `packages/repository-knowledge/src/patched-concept-reads.ts` gives the concepts after the changes. A document that came gets a concept from its bytes, one that went loses it, and a registered concept whose document is gone keeps its place without a publication. A publication that the walk does not reach is observed again whenever a path moved.
- `packages/repository-knowledge/src/patched-freshness.ts` judges freshness. A concept is asked again when a unit version it cites left or joined, or when it was not judged before.
- `packages/repository-knowledge/src/linked-claims.ts` gives the claims of a concept that the kept corpus had not judged.
- `packages/repository-knowledge/src/patched-corpus.ts` only orders these steps and stores the result.

A file that came and was read is one of the readings that a stopped patch keeps (ADR-0990).

### What still asks for a full preparation

- Each path that ADR-1169 leaves to a full scan, and each edit that ADR-0990 leaves to one.
- A file at the path under which a scan names the Git revision.
- A changed document that takes the identity of a registration at another path, or that leaves one a registration had yielded to.
- A publication whose bytes are not those the patch just read, or a kept read that was lost.

### A generated file that a scan left out

A scan leaves a generated page such as `docs/knowledge/index.md` out of its sources and its fingerprint. Walking its folder again put the page into the fingerprint, so the next touch of the page looked like an edit of a file that has no source, and led to a full scan. It was also counted twice against the limit of files. The walk now leaves these pages out, for inspections as well.

### No limit of changed files

ADR-1174 scans in full when more than one in ten files would be read again. A query has no such limit: in the runs below a patch of many files did not cost clearly more than a full preparation, and a stopped patch keeps the files it finished.

### Failure and privacy

No event or failure code is added. A coded failure while patching leads to the full preparation, which meets it again and reports it. The witness has a new schema and holds more repository paths, in the ignored state folder that already names every scanned file. A witness of an earlier schema counts as absent.

## Measurements

Two clones of this repository, the second with twice the files. Each run was a new process that prepared and answered one query right after one change of one TypeScript file. CPU time in ms, medians and ranges of three runs, both builds in turns, source bundles, load 27 to 48. Both builds gave the same answers.

| Change  |  Files | Before                 | After                  |
| ------- | -----: | ---------------------- | ---------------------- |
| Added   | 12,454 | 2,896 (2,808 to 2,909) | 742 (702 to 754)       |
| Added   | 24,792 | 5,469 (5,168 to 5,816) | 1,138 (1,096 to 1,376) |
| Renamed | 12,454 | 3,099 (3,022 to 3,222) | 696 (671 to 726)       |
| Renamed | 24,792 | 5,671 (5,502 to 5,790) | 1,177 (1,164 to 1,347) |
| Removed | 12,454 | 2,925 (2,829 to 3,049) | 756 (754 to 770)       |
| Removed | 24,792 | 5,649 (5,543 to 5,914) | 1,130 (1,088 to 1,429) |
| Edited  | 12,454 | 682 (644 to 706)       | 685 (625 to 724)       |
| Edited  | 24,792 | 1,158 (1,018 to 1,244) | 1,180 (1,006 to 1,475) |

Many files at once, 12,454 files in the repository, one run each, load 35 to 63. "New" adds TypeScript files. "Touched" gives files a new stamp and the same bytes:

| Files | New, in full | New, patched | Touched, in full | Touched, patched |
| ----: | -----------: | -----------: | ---------------: | ---------------: |
|   300 |        3,916 |        1,819 |            2,961 |            1,512 |
| 1,000 |        4,573 |        2,840 |            3,051 |            2,952 |
| 2,500 |        5,884 |        4,388 |            3,468 |            3,531 |
| 5,000 |        7,015 |        7,005 |        not timed |        not timed |

The time in an installed release is unknown.

## Limits

- A patched query still grows with the repository, from about 0.7 to 1.2 s here. It lists every folder, reads the stat of every file, and decodes the kept corpus. This is a known defect, not an accepted cost: `pli_c72fbe3de88bed5af6e30aac` holds the listing and the stats.
- A change of stored knowledge made a query prepare in full, and a full preparation that read a file written less than two seconds before kept no corpus, until [ADR-1209](1209-follow-stored-knowledge-that-moved-in-a-query.md).
- The comparison with many files has one run per size, so a difference of a few percent there is not known.

## Alternatives

- **Take the paths from the inspection's kept scan.** It may be of another moment than the corpus, and a query runs in a repository no inspection has seen.
- **Keep every source in the witness.** It would be read by each query, also when nothing changed, and only the exceptions are needed.

## Verification

- `packages/repository-knowledge/test/patched-corpus-paths.test.ts` compares each patched query with a full preparation without caches: its hits, freshness, unsearched documents, and snapshot id, and the witness it stores. Its scenes add, remove, rename, and replace documents, sources, links, and ignored files, and it checks each case that must be prepared in full.
- `packages/repository-knowledge/test/scan-following-paths.test.ts` checks that a touch of a left-out page after a change beside it asks for no full scan.
- `packages/repository-knowledge/test/corpus-read-observer.test.ts` checks which stamp a publication has: the scan's when the walk reached it, none while that stamp is racy, and otherwise one that says its folders were not walked.
- 29 faults were planted one at a time in the changed lines. These files with the other tests of patched preparation (144 tests) caught each of them. An earlier round and the review found 3 faults that no test caught: a folder two levels below one that is no longer walked, a racy stamp, and a publication beyond the walk. Each has a test now.
