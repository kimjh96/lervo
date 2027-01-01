# ADR-1209: Follow stored knowledge that moved in a query

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0990](../0990-prepare-only-what-an-edit-changed.md) (which changes a query follows, and when a corpus is kept)
Amends: [ADR-0837](../0837-reuse-a-querys-prepared-corpus-while-what-it-read-holds.md) (a stamp within the racy window no longer keeps the corpus from being stored)
Amends: [ADR-0839](../0839-keep-a-querys-concept-and-publication-reads-across-edits.md) (a read that no stamp vouched for is kept)
Amends: [ADR-1185](1185-follow-the-files-that-came-and-went-in-a-query.md) (two cases that asked for a full preparation)
Amends: [ADR-1174](1174-keep-a-full-scan-that-read-files-just-written.md) (its rule for a scan now also holds for the corpus of a query)
Amends: [ADR-1169](1169-follow-the-files-that-came-and-went-since-a-kept-scan.md) (a moved decision taxonomy asked for a full scan)
Related: [ADR-0906](../0906-search-every-current-document.md), [ADR-1042](../1042-make-a-snapshot-id-from-one-hash-per-group-of-sources.md), [ADR-1163](../1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md)
Work record: `pli_54eedeaad705d64e4da8e0bd`

## Context

ADR-0990 and ADR-1185 let a query patch its kept corpus when files were edited, came, or went. Two cases still scanned the repository in full:

1. **Stored knowledge moved.** One changed file under `.lervo/knowledge` or among the structural concepts and bundles may change any judgment, so the query prepared everything again. The scan was most of it, 1.6 s of 3.0 s of CPU time with 12,454 files and 3.1 s of 5.7 s with 24,792, although no source had moved. In this repository 45 commits touched `.lervo/knowledge` between 2026-12-20 and 2027-01-01, 39 of them the document layout, and Lervo itself writes the structural concepts.
2. **Nothing was kept and a file had just been written.** The stamp of a file written less than two seconds before does not prove its bytes, so the full preparation stored no corpus and the next query was a full one again. An agent that edits and asks in turn stayed there after each upgrade.

## Decision

### Stored knowledge that moved is judged again from the kept sources

A full preparation has two parts: the scan, and what is made of the scan and stored knowledge. The second part is now one function, `searchedCorpus` in `packages/repository-knowledge/src/searched-corpus.ts`, with two callers:

- `packages/repository-knowledge/src/query-corpus-preparation.ts` scans and gives it the sources of that scan.
- `packages/repository-knowledge/src/patched-corpus.ts` gives it the sources of the kept scan index, after it put the files that were edited, came, or went in place.

`packages/repository-knowledge/src/searched-sources.ts` says what it may ask of either: the sources, the units' identities, the whole-file unit of a source, which unit versions are held, and the snapshot of a publication.

So every concept is judged again when stored knowledge moved, by the code that judges it in a full preparation. Only the concept files whose stamps moved are read (ADR-0839), and no source is.

### A moved document layout is followed

The layout file holds the decision taxonomy. A scan orders its reads by it, and a judgment takes the archive folders from it. The order decides what a scan holds only when the scan released text for the budget, and no index is kept of such a scan. A patch whose texts pass the budget gives way to a full scan. So the scan that a query or an inspection follows is the same under a moved layout, and both follow it. What is made of the scan reads the layout again. A scan that one process reuses may have released text, so a moved layout still ends it (ADR-0582).

### A full preparation is kept whatever its stamps say

A file whose stamp proves nothing yet is named in the witness with the stamp of no file, for the three kinds of reads: a file of the walk whose bytes the scan or the query asked for, a file of stored knowledge, and a publication beyond the walk. The scan does not read a file that its name, kind, or size decides, such as `credentials.md`, but a query reads it when it is registered (`packages/repository-knowledge/src/prepared-corpus.ts`). The next query takes it for one that moved, reads it again, and follows the rest. A concept read that no stamp vouched for is kept under that stamp too, and its key binds the value, because the stamp does not (`packages/repository-knowledge/src/prepared-concept-reads.ts`).

An input that could not be observed still keeps the corpus from being stored.

A patch still stores its result only once the stamp of every file of the walk proves its bytes. Until then the older corpus stays and the next query patches it again. ADR-1174 gives the reason: from the older corpus a new image is a file that came, which is followed, and from a corpus with the stamp of no file it is an edit of a file that is no ordinary text, which is not. Stored knowledge and a publication beyond the walk have no such difference, so a patch is stored while one of their stamps proves nothing.

### What still asks for a full preparation

Another build or policy value, and each case that ADR-0990, ADR-1169, and ADR-1185 name. A remark in the policy file changes no value, so it is followed.

### Failure and privacy

No event or failure code is added. The witness and the concept reads have new schemas, and a file of an earlier one counts as absent. They hold what they held before, in the ignored state folder.

## Measurements

Two clones of this repository, the second with twice the files. Each run was a new process that prepared and answered one query right after one change. CPU time in ms, medians and ranges of three runs, both builds in turns, source bundles, load 23 to 38. Both builds gave the same answers.

| Change                       |  Files | Before                 | After                  |
| ---------------------------- | -----: | ---------------------- | ---------------------- |
| One registration             | 12,454 | 2,811 (2,809 to 3,275) | 1,113 (997 to 1,131)   |
| One registration             | 24,792 | 5,283 (4,822 to 6,206) | 1,620 (1,444 to 2,049) |
| The document layout          | 12,454 | 2,808 (2,738 to 3,561) | 1,071 (1,022 to 1,133) |
| The document layout          | 24,792 | 5,876 (5,296 to 5,878) | 1,595 (1,584 to 1,723) |
| One document, for comparison | 12,454 | 802 (689 to 931)       | 719 (717 to 821)       |
| One document, for comparison | 24,792 | 1,135 (1,099 to 1,183) | 1,024 (999 to 1,330)   |
| A document just written      | 12,454 | 2,979 (2,958 to 3,080) | 713 (687 to 731)       |
| A document just written      | 24,792 | 4,631 (4,614 to 5,544) | 946 (943 to 972)       |

The last rows are the second of two queries after an edit of one document, with no corpus kept before the first. The time of the file lay ahead of the clock, so its stamp proved nothing to either query.

A reviewer timed a whole lint after a moved layout in a copy of this repository, once for each build: 1,332 ms of CPU time, and 3,048 without this change. The time in an installed release is unknown.

## Limits

These are known defects, not accepted costs.

- A query after stored knowledge moved judges every concept again and decodes every unit identity, so it still grows with the repository. `pli_60cdaa13866bfbabaf4ad207` holds both this and the listing and the stats of every file, with what would open it again.
- While queries begin within two seconds of a write, each one patches the older corpus with every file changed since.
- After a full preparation that read a file that is no ordinary text just after it was written, the next query prepares in full once more. A registered document whose name may be that of a secret is such a file. An image is not, because neither the scan nor the query reads it.

### What would open the remaining growth again

The work that began with ADR-1163 stops here. What is left is a known defect and not an accepted cost. One record, `pli_60cdaa13866bfbabaf4ad207`, now holds it in place of those that earlier decisions name:

| Earlier record                 | What is left                                                                                                         | What opens it again                                                                   |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `pli_05c60cfbc14594f4bd19c8f6` | An inspection runs every step after an edit of a document and after a commit.                                        | Its CPU time passes 5 s at p95 in an installed release, or the owner finds it slow.   |
| `pli_c72fbe3de88bed5af6e30aac` | Each look lists every folder and reads the stat of every file.                                                       | A repository passes 50,000 files, or a file monitor can prove that it missed nothing. |
| `pli_4da6efe6bc8512bc8820d467` | A look at a recorded inspection walks the folders outside the revision.                                              | The same.                                                                             |
| `pli_cda420a8fe8548c63a9b92b4` | A recorded inspection can name the wrong stale documents after a change that only Git sees, until the next change.   | One report of a wrong stale document.                                                 |
| `pli_8914a156178cf1d7e9d2679e` | The first edit of code after a generation inspects in full, and so does each one while a document waits to be moved. | It still does in a repository where no document waits and nothing was just generated. |
| `pli_a0539433eee73c3a7b939728` | A query after stored knowledge moved judges every concept again.                                                     | Its CPU time passes 2 s at p95 in an installed release.                               |

## Alternatives

- **Judge again only the concepts that a moved file of stored knowledge names.** A claim names its concept, but a relation, a bundle, a registration that yields to another document, and the archive folders reach further. Each would need its own rule beside the one that judges all. The judging is the smaller part of the cost; it has its own record above.
- **Wait until the stamps prove the bytes.** It would add up to two seconds to a query.

## Verification

- `packages/repository-knowledge/test/patched-corpus-knowledge.test.ts` changes one kind of stored knowledge at a time, alone and with files that were edited, came, or went, and compares the query with a full preparation without caches: its hits, freshness, unsearched documents, and snapshot id, and the witness it stores. It does the same after a file was written just before a full preparation or a patch, and where a document could not be read or an input not observed.
- The same file registers a document that the scan judges by its name and writes it just before a full preparation: the witness has the stamp of no file for it, also when its bytes were no text, and the next query reads it again. After an image was written, the next query follows. A reviewer found the two wrong answers that this prevents, with a clock that ticks in whole seconds.
- `packages/repository-knowledge/test/query-read-observation.test.ts` checks which files have the stamp of no file, and `packages/repository-knowledge/test/prepared-concept-reads.test.ts` that such a read is bound by its value.
- `packages/repository-knowledge/test/scan-following-changes.test.ts` follows a moved layout in an inspection and compares it with a full scan. `packages/repository-knowledge/test/scan-reuse.test.ts` shows that a scan which released text is made again then.
- 24 faults were planted one at a time in the changed lines, and the tests of query preparation and of followed scans caught each in the end. Some were not caught at first. Tests were added for them, or the condition was needless and is gone: two that asked whether the taxonomy had moved, and two that kept a patch from being stored.
