# ADR-1174: Keep a full scan that read files just written

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1163](../1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (when a scan is kept, and how many changed files a scan follows)
Amended by: [ADR-1185](1185-follow-the-files-that-came-and-went-in-a-query.md) (a query follows changed files without a limit)
Related: [ADR-0990](../0990-prepare-only-what-an-edit-changed.md), [ADR-1169](1169-follow-the-files-that-came-and-went-since-a-kept-scan.md)
Work record: `pli_ece90cd4b8d3fe807af6ae75`

## Context

The stamp of a file that was written less than two seconds before its stat does not prove its bytes: the file may change again within the same tick of the clock. A scan that read one such file was not kept at all. That is harmless while an earlier scan is kept, since the next one follows that. But with none, as after an upgrade, an inspection right after an edit scanned in full and kept nothing, and so did the next one. In a clone of this repository four such scans in a row each took 2.1 to 2.3 s of CPU time.

## Decision

A full scan is kept whatever its files' stamps say. `packages/repository-knowledge/src/stored-scan-fingerprint.ts` stores, for a file whose stamp proves nothing, the stamp of no file. The next scan takes such a file for one that moved, reads it again, and follows the rest. An edit that a stamp would hide is therefore read too.

A scan that followed a kept one is stored only once every stamp proves its file, as before. Until then the kept one stays, and the next scan follows it again. An image that has just come shows why: from the kept scan it is a file that came, which is followed whatever it holds (ADR-1169), while from a scan that stored it without a stamp it would be an edit of a file that is no ordinary text, which is not.

The kept corpus of a query still needs every stamp to prove its bytes (`packages/repository-knowledge/src/prepared-corpus.ts`). That a query keeps none until then is a known defect, not an accepted cost: `pli_54eedeaad705d64e4da8e0bd` holds the work that ends it.

### Many changed files

A followed scan makes the units of each file it reads, where a full scan takes them from its cache. With thousands of such files, as in a new clone or after a change of branch, following cost more than a full scan. `packages/repository-knowledge/src/scan-following-changes.ts` now scans in full when more than one in ten of the files the kept scan had would be read again. It counts the edited files and those that came.

No event, failure code, or stored field is added.

## Measurements

The clone of ADR-1163 with 12,454 files. CPU time of the scan in ms, source bundles, each run a new process, load 32 to 46.

With nothing kept at first and an edit just before each of four runs, the first scan of either build was full, at 2,335 and 2,272. The next three took 2,091 to 2,152 before and 704 to 708 after.

The second table sets the clock of some TypeScript files ahead, scans once, waits, and then times a scan of the unchanged files. Medians and ranges of three runs, both builds in turns:

| Files whose stamp proved nothing | Before                 | After                            |
| -------------------------------: | ---------------------- | -------------------------------- |
|                              100 | 2,207 (2,191 to 2,216) | 911 (872 to 948)                 |
|                            1,000 | 2,447 (2,394 to 2,668) | 2,135 (2,091 to 2,174)           |
|                            1,500 | 2,550 (2,480 to 2,901) | 2,755 (2,678 to 3,525), followed |
|                            5,000 | 3,018 (2,258 to 3,311) | 3,017 (2,916 to 3,056), in full  |

These runs had the limit at one in eight, which followed 1,500 files. It cost more than a full scan there, so the limit was set to one in ten, 1,245 files here. No run timed the new limit at 1,500. Without a limit, two runs with 5,000 files took 5,552 and 6,712.

The time in an installed release is unknown.

## Limits

- The share was measured in one repository of TypeScript and Markdown. In another the break-even may lie elsewhere; the answer is the same either way.
- With nothing kept, a full scan that read an image or another file that is no ordinary text just after it was written is followed by a second full scan (ADR-0990). That ends with the first scan that begins two seconds after the write.
- While every scan begins within two seconds of a write, the kept scan stays the older one, and the files that changed since are read again each time. Past the share above a full scan takes over. A single file whose time lies in the future has the same effect until that time.
- A query that patches its corpus has no such limit. [ADR-1185](1185-follow-the-files-that-came-and-went-in-a-query.md) gives the runs behind that.

## Alternatives

- **Wait until the stamp proves the bytes.** It would add up to two seconds to a command.
- **Give a followed scan the unit cache.** It would make each changed file cheaper, but reading the cache costs every followed scan, and most follow a few files.

## Verification

- `packages/repository-knowledge/test/scan-following-changes.test.ts` scans in full just after an edit, and checks that the next scan reads that file again and no other group is made, that an edit of the same size is seen, and that a later scan no longer reads it. It also checks both sides of the limit, with edited files and files that came. Each scan is compared with one that reads every file.
- `packages/repository-knowledge/test/scan-following-paths.test.ts` adds an image, an oversized text, a file with a secret's name, a skill's binary file, and a generated page just before a scan, and checks that the next four scans follow.
- `packages/repository-knowledge/test/prepared-corpus.test.ts` checks that a query keeps no corpus while a file that only its scan reads may still change.
- Six planted faults each fail one of these tests. The first run missed one of them, a corpus kept too early, and the query's test was added for it. The sixth stores a followed scan with a file whose stamp proves nothing. A reviewer measured what that cost: 1,630 to 1,918 ms of CPU time for the second scan after a new image, against 572 to 589 before.
