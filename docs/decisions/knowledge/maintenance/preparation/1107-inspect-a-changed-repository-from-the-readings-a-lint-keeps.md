# ADR-1107: Inspect a changed repository from the readings a lint keeps

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1058](1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md) (which commands use the kept caches)
Amends: [ADR-1081](1081-judge-an-unchanged-document-from-the-facts-an-earlier-lint-read.md) (who keeps the facts, and a scan handed in with them)
Amends: [ADR-0829](0829-reuse-an-unchanged-files-reading-across-query-processes.md) (an inspection that plans without applying passes the cache of file readings too)
Amends: [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md) (a preparation that completes records what it could not store)
Amends: [ADR-0842](0842-keep-only-unit-identities-in-a-querys-source-unit-cache.md) (the structural plans take unit identities too)
Amends: [ADR-0923](../../../operations/trace/0923-show-the-last-recorded-knowledge-lifecycle-and-record-it-in-the-background.md) (the background recording keeps its readings)
Amends: [ADR-0356](../../../operations/trace/0356-reuse-exact-terminal-knowledge-lifecycle-inspections.md) (what a `lervo terminal status` with no exact entry costs)
Related: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md)
Work records: `pli_212d744b`, `pli_f61d4565`, `pli_0bf8d5be`, `pli_047485cc`

## Context

`lervo terminal status` keeps the lifecycle it found for the exact revision of the repository (ADR-0356). One changed file moves the revision, so the next status inspected the whole repository again. In a checkout of about 12,000 files that took 64 to 116 s and 21 to 25 s of CPU time, at load averages of 38 to 54.

In a profile of one such run, parsing every JavaScript and TypeScript file was the largest part, 23.7 s of 44 busy seconds with the profiler on. The rest was mostly reading every file, waiting for Git to list who changed each document, and the plans themselves. `lervo knowledge lint` and a query already keep the first three for the files and commits that did not change.

## Decision

`lervo terminal status` inspects from the caches that a lint and a query keep, and stores its own readings there.

- `scanConfiguredKeepingFiles` in `packages/repository-knowledge/src/configured-scan-kept-files.ts` makes the one scan of the inspection, and `apps/cli/src/terminal-knowledge-lifecycle-readings.ts` gives it and the histories below to every step. An unchanged file is not parsed. Its text is read only when a plan reads it from the scan: an instruction, a file of an agent's artifacts, or a document whose place follows its text (`layoutReadsText` in `packages/repository-knowledge/src/repository-layout-source-classification.ts`), for example a decision outside every route. Every other document is placed by its path.
- All steps of the inspection share one set of the Git histories a lint keeps, under the same stamp (ADR-1058). A set stores only what its own run asked for. In a trial where the normalization inspection and the lint each kept a set, each dropped the other's histories, and Git was asked again on every status.
- The lint and the normalization inspection judge an unchanged document by its kept facts (ADR-1081), and the lint brings the stored relation web to the checkout instead of building one to throw away. So an edit that Git was told not to name can stay unseen by the unconnected-document check for up to an hour, as in `lervo knowledge lint`.
- The plans take a document's title and historical marker from its kept facts too, so they need no text of an unchanged document. A plan that is given a scan without a text it needs, and not its facts, stops with an error. A caller that hands a plan its scan has to say where the facts are, or that the scan holds every text: `PreparedScanWithFacts` in `packages/repository-knowledge/src/document-text-facts.ts` refuses the one without the other when it is compiled. Before, two calls inside the plans of a repository with a recorded Claude bridge forgot the facts, and an inspection failed where it had answered (found by Orin's review).
- The layout plan, the structural plan, and the bridge share one set of derivations in memory (ADR-1045), so a concept file is written once for all three.
- The structural plans take units that hold only their identities. None of them reads more of a unit.

A scan whose text is deferred must give each plan what a full scan gives. Two places did not, and both are corrected where the difference arose:

- The written inventory named the deferral. `sourceWithoutText` in `packages/repository-knowledge/src/scan-snapshot-ids.ts` now leaves the mark out of the inventory as well as the snapshot IDs, because a deferred source names the same bytes as a held one.
- A layout plan rewrites every file that names a moved document. It read again only files left out for the scan budget. It now reads a deferred file too, and only when a document moves.

### Who keeps readings

Four do:

- `lervo terminal status`.
- `lervo terminal declare`, when the turn changed the repository.
- The resident, for the lifecycle it records in the background (ADR-0923).
- The knowledge snapshot of a registered repository's own checkout, whoever takes it: a prompt, the process after a Stop, or the resident after a commit. An ID names bytes by their hashes, so `snapshotConfiguredKeepingFiles` reads no unchanged file for it, documents included.

Each keeps its readings in a repository the owner holds too. The two commands run because someone asked for them, like `lervo knowledge lint`. The resident and the hooks already write the recorded lifecycle, the snapshot, and the health projection there, and these caches are the same kind of thing: state under `.lervo/state` that Lervo rebuilds from the repository. A hold stops upgrades, stages, publication, and continuity (ADR-0561). The lint that an upgrade runs itself still keeps nothing (ADR-1058).

Three do not, because they have almost nothing to gain:

- The Stop hook and the settlement worker inspect only when the turn has a declaration of the present revision. That declaration inspected the same bytes and recorded the result, so they read the record. They inspect again only when it could not be stored, or when the structural knowledge, the CLI version, or the recorded executions and verifications changed in between.
- Attention inspects only in a checkout where no lifecycle was ever recorded.

### Failure meaning

A cache that could not be stored is named once, code first. A command names it on its error output, and the resident in its log, with the time and the repository (`apps/cli/src/resident-projection-command.ts`). A snapshot has nobody to tell, because a hook's output belongs to the provider. Each of them also leaves the record of [ADR-0838](0838-keep-a-stopped-querys-file-readings-and-extractions.md), item 4, and `lervo application attention` shows it until a later try stores the cache. The log alone names a relation web that was not stored and histories that moved while they were read, because neither is a failed write of a cache that a record can name. The result and its exit code do not change, and the next run prepares that cache again. A cache that cannot be read counts as absent.

## Measurements

A checkout of this repository with about 12,000 files. After each one-line edit of one TypeScript file, both builds inspected the same bytes, in turns, with the recorded lifecycle removed between them. Seven edits, load average 27 to 39 around the first five and not recorded for the last two:

| Build                         | Wall time, median | Range          | CPU time, median | Range          |
| ----------------------------- | ----------------: | -------------- | ---------------: | -------------- |
| The build before this change* |            65.3 s | 39.2 to 92.9 s |           22.1 s | 21.4 to 22.6 s |
| This change                   |            19.8 s | 16.9 to 25.1 s |            7.3 s | 6.8 to 10.9 s  |

\* The commit before the runtime was split (ADR-1102), whose inspection is the same.

The slowest CPU time is the first run, which stored the histories. Both builds named the same issues and advisories after every edit. After four of the seven they differed in `activation` and `runtimeActivation`, which hold the time of the last hook, and other agents' sessions ran hooks meanwhile.

The same comparison for the resident, in a clone of this repository with 12,202 files. After each one-line edit of one TypeScript file, one build ran both ways on the same bytes, in turns: reading every file as before, and from kept readings. CPU time includes Git. Five edits each, load 31 to 46 for the snapshot and 21 to 25 for the recording:

| What runs                  | Reads        | Wall time, median | Range          | CPU time, median | Range          |
| -------------------------- | ------------ | ----------------: | -------------- | ---------------: | -------------- |
| Snapshot after a commit    | every file   |            70.5 s | 46.9 to 91.7 s |           14.4 s | 13.2 to 16.6 s |
| Snapshot after a commit    | what changed |            11.9 s | 7.3 to 13.0 s  |            3.5 s | 3.3 to 3.7 s   |
| Recording of the lifecycle | every file   |            38.1 s | 24.6 to 41.9 s |           20.1 s | 18.0 to 21.2 s |
| Recording of the lifecycle | what changed |            10.8 s | 7.3 to 11.4 s  |            5.7 s | 5.4 to 6.0 s   |

The snapshot IDs, issues, and advisories were equal after all ten edits. The recording from kept readings, but without the kept facts and the stored web, took 7.4 s of CPU time in five earlier edits (7.1 to 8.2 s, load 39 to 52). A declaration runs the same inspection, with the execution events added. It was not timed on its own.

The process after a Stop, in a clone with 12,206 files: the built hook runtime ran `prefetch-context` after each one-line edit of one TypeScript file, the build before this change and this one on the same bytes, in turns. CPU time includes Git. Five edits, load 26 to 53:

| Build              | Wall time, median | Range          | CPU time, median | Range          | Peak memory, median |
| ------------------ | ----------------: | -------------- | ---------------: | -------------- | ------------------: |
| Reads every file   |            57.9 s | 46.3 to 86.0 s |           12.5 s | 12.4 to 15.2 s |             403 MiB |
| Reads what changed |            15.0 s | 10.3 to 33.5 s |            3.6 s | 2.8 to 3.8 s   |             252 MiB |

The snapshot IDs were equal after all five. The first run, with nothing kept yet, took 11.6 s of CPU time. A prompt computes the ID with the same function. It was not timed as a prompt.

The hook runtime grew from 3,566,530 to 3,566,726 bytes, because it already held the modules that read the caches. Its start took 223 ms of CPU time before and 212 ms after (medians of 20 starts each, 167 to 258 ms and 179 to 249 ms).

The scan and the three plans of an inspection, before and after the plans took kept facts and shared their derivations (`pli_047485cc`), in two clones of this repository with 2,308 documents. One line was added to the same TypeScript file in both, and a new process ran each version, in turns. Seven edits, load 33 to 61, CPU time without Git:

| What runs          | Before, median | Range        | After, median | Range        |
| ------------------ | -------------: | ------------ | ------------: | ------------ |
| Scan               |          2.7 s | 2.1 to 2.9 s |         1.9 s | 1.6 to 2.2 s |
| Layout plan        |         0.12 s | 0.11 to 0.15 |        0.11 s | 0.09 to 0.29 |
| Structural plan    |         0.72 s | 0.58 to 0.94 |        0.72 s | 0.55 to 0.90 |
| Instruction bridge |         0.37 s | 0.30 to 0.48 |        0.22 s | 0.19 to 0.26 |
| All four           |          3.9 s | 3.1 to 4.4 s |         2.9 s | 2.5 to 3.6 s |

These are builds in a checkout. The times of an installed release are unknown.

## What still follows the size of the repository

- The walk looks at every file. Only that finds an edit that nobody announced.
- Known defect, not accepted: the three plans still do work for every file, so their cost grows with the repository. They took 1.0 s of CPU time together at 2,308 documents (the table above). The structural plan and the bridge put each source in a group, write its line of a page, and compare the files they came to with the ones on disk; the layout plan looks at every path. No single step stands out. `pli_a5403572` holds the work that makes them do only what an edit changed. A plan depends on all documents through its pages, its collisions, and its capacity, so that work also needs a test that a patched plan equals a whole one.

## Alternatives

- **Hold every text.** It needs neither correction above, but reads more than 9,000 files that no plan asks for.
- **Keep the concept files on disk.** It was built and measured in one process, in turns, at load 36 to 42. Leaving out the first round, the medians of three rounds for the three plans were 0.59 s of CPU time from the disk, 0.69 s with derivations shared in memory, and 0.78 s with neither. About 0.1 s does not pay for 2 MB and another cache that can fail.
- **Keep the last lifecycle and skip the inspection.** An edit can break a link or an instruction, which is what the command is asked for.

## Verification

- `packages/repository-knowledge/test/configured-scan-kept-files.test.ts`: each plan, the normalization inspection, and the lint give the same answer from a kept scan and a full one, after an edit of code, an edit of a document, and a removal. No text of an unchanged document is held unless its place follows it. Only the changed code file is read and parsed, references are taken only from a changed document, and a snapshot ID reads no unchanged file.
- `packages/repository-knowledge/test/repository-layout-migration.test.ts`: a deferred file that names a moved document is rewritten as from a full scan.
- `apps/cli/test/terminal-status-kept-readings.test.ts`: the inspection finds the same with and without kept readings, a second inspection asks Git for no document's authors, the recording in the background finds what a whole inspection finds after edits of code and of a document, and each cache that could not be stored is named once.
- `apps/cli/test/terminal-declaration-kept-readings.test.ts`: a declaration through the real hooks stores its readings, and one that cannot names each cache once and finds the same.
- `apps/cli/test/terminal-knowledge-snapshot.test.ts`, `apps/cli/test/resident-projection-prefetch.test.ts`, and `apps/cli/test/resident-projection-command.test.ts`: the snapshot from kept readings is that of a whole scan and keeps its own, the resident records the lifecycle from kept readings (`apps/cli/src/resident-projection-prefetch.ts`), and its log names what could not be kept.
- `packages/repository-knowledge/test/stopped-preparation.test.ts`: a snapshot that completes or fails, and an inspection scan, record a cache they could not store, and a later one that stores it removes the record.
- `apps/cli/test/terminal-knowledge-lifecycle-steps.test.ts`: the inspection names an instruction bootstrap that has something to do, and a lint that is partial or not valid. It gives the three plans the kept facts and one set of derivations.
- `apps/cli/test/terminal-knowledge-lifecycle-recording.test.ts`: attention shows each cache and Git history that an inspection could not store, by the resident or by a command, until a later one stores it.
- Ten faults were planted one at a time where the readings, the facts, and the web are handed over and named. The first run caught seven. The other three only made the inspection slower or silent, so `terminal-status-kept-readings.test.ts` now checks what each step is handed and that a web that was not stored is named. With that each of the ten is caught.
