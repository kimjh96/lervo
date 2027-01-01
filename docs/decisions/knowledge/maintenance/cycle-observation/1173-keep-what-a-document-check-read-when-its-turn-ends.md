# ADR-1173: Keep what a document check read when its turn ends

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0832](../admission/0832-yield-every-long-resident-stage-to-a-waiting-upgrade.md) (an abandoned document check leaves what it read), [ADR-0982](../admission/0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (its scan goes on where the abandoned one stopped)
Amends: [ADR-1107](../preparation/1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (the document check keeps its readings too), [ADR-1081](../preparation/1081-judge-an-unchanged-document-from-the-facts-an-earlier-lint-read.md) (the resident's document check stores what it derives from documents)
Amended by: [ADR-1206](../preparation/following/1206-ask-git-only-what-no-earlier-document-check-was-answered.md) (the questions keep their answers and give way)
Related: [ADR-0838](../preparation/0838-keep-a-stopped-querys-file-readings-and-extractions.md) (what a stopped scan stores), [ADR-1163](../preparation/1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (the scan after an edit)
Work records: `pli_dbc9e7f5`, `pli_06ef03b5`

## Context

The resident checks every third turn which documents have gone stale. On 2026-12-31 such a check of this repository was cut by the 20 minutes of ADR-0982, after 1,195 seconds. Two causes showed in its cost line and in the code:

- **It read the whole repository each time and kept nothing.** The scan was cut after 739 seconds, in which the process got 18 seconds of CPU time. `observeDocumentFreshnessFindings` ran its lint without the kept readings that `lervo knowledge lint` has used since ADR-1058. So the next check would have started at the first file again, and so does each check after a commit that changes one file.
- **The other 456 seconds had no name.** The scan was the last thing that ran, so they were spent before it. The Git commands in the line are those that bring the knowledge store view to its base. Which part of that took the time is unknown.

## Decision

1. **The document check keeps its readings and uses them.** It runs its lint with `preparationCache: "reuse"`. A check that is cut stores what it read of each file, and the next one goes on from there (Limits says how far). After a commit, a check reads the files that changed (ADR-1163).
2. **Each step of the check has a name in the cost line.** [Cycle cost observation](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/resident-cycle/cycle-cost.md#scopes) lists them. `view_sync` is named where the view is brought to its base, so the other steps that work in the view name it too.
3. **Readings that could not be stored are shown.** The check runs in the knowledge store view, so its records of ADR-0838 are in that folder. `lervo application attention` reads that folder as well.

What the check finds does not change. The rules of when a kept reading may be used are those of ADR-1163, and a judgment is still recorded only after the whole scan (ADR-0832).

`packages/repository-knowledge/src/document-freshness-observation.ts` runs the lint and names its steps, `packages/repository-knowledge-runtime/src/freshness-stage.ts`, `packages/repository-knowledge-runtime/src/freshness-stage-observation.ts`, and `packages/repository-knowledge-runtime/src/freshness-pending-review.ts` name those of the stage, `packages/repository-knowledge-runtime/src/knowledge-store-view-convergence.ts` and `packages/repository-knowledge-runtime/src/knowledge-store-view-sync.ts` those of the view, and `apps/cli/src/operating-attention-inspection.ts` says which folders are read for records.

## Measurements

On 2026-12-31 a build before this decision (old) and one with it (new) ran the check alone, on a clone of the installed view of this repository (12,000 files), on the owner's Mac while other agents worked. The clones started from the same state, and each run followed a new commit or a cut.

**After a commit that changes one document and one source file**, at the low priority the resident runs in, in the order they ran:

| Build | Wall time | CPU time | CPU time of the repository scan | Load per minute |
| ----- | --------- | -------- | ------------------------------- | --------------- |
| old   | 1,000 s   | 40.5 s   | 26.8 s                          | 34              |
| new   | 92 s      | 8.4 s    | no full scan                    | 25              |
| new   | 68 s      | 8.7 s    | no full scan                    | 18              |
| old   | 223 s     | 27.5 s   | 16.9 s                          | 26              |

Each of the four runs found 85 documents. The load fell during the runs, and tests of this change ran beside the first, so the wall times say less than the CPU times.

**After a cut**, one run each:

- Cut after 8 seconds at normal priority: the next scan took 3.5 seconds of CPU time. A whole scan of the old build took 11.2 and 11.3.
- Cut after 60 seconds at the low priority, while the scan still read files: the next scan took 24.6 seconds of CPU time. That is no gain that can be told from the noise (see Limits).

A cut by the real 20 minutes, and the steps before the check, were not measured.

## Alternatives rejected

- **Raise the 20 minutes.** Other repositories would wait longer, and a slower Mac would meet the new bound.
- **Let the scan give way between parts and hold its place in memory.** It would be lost with the process, and an upgrade ends the process.
- **Scan the checkout and not the view.** The view holds the proposals that are not in the checkout yet, so the check would ask again about documents Lervo has already corrected.

## Failure and privacy

No event, state, or failure code is new. The caches hold paths, hashes, sizes, and IDs, no text of a file, and a cost line holds the names of steps. A cache that is absent, unreadable, or of another build means a full scan. The caches of this repository's view take 38 MB on the disk. They replace themselves and do not grow with time.

## Limits

- A scan reads all files first and extracts their parts after that. A cut while it reads keeps the readings and no extraction, so the next check opens the files again to extract them. Only a cut during the extraction, or later, saves that part of the work.
- At the time of this decision only the scan was abandoned, and `questions` kept nothing between checks. [ADR-1206](../preparation/following/1206-ask-git-only-what-no-earlier-document-check-was-answered.md) ended both.
- These are builds in a checkout. The outcome is judged in the installed product: checks that reach their end, and the wall and CPU time of the scan before and after.

## Verification

- `packages/repository-knowledge/test/document-freshness-kept-readings.test.ts`: the check after a cut reads only what the cut one had not; one edited file is the only one read, and the findings stay; an unstored cache leaves its record; a whole check and a cut one name their steps. Without the kept readings the first three fail.
- `packages/repository-knowledge-runtime/test/knowledge-store-view-freshness.test.ts`: a check in the view that gives way names the steps up to the scan.
- `apps/cli/test/stopped-preparation-attention.test.ts`: a record in the view is shown.
- `packages/repository-knowledge-runtime/test/effect-fence-sweep-harness.test.ts`: the check now writes caches between an edit and the next source fence, so [the write census](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/resident-cycle/source-fences.md#durable-write-census) names them as exempt. After edits that change no size, what goes on from the caches says what reading every file says. It fails when a kept scan drops the changed files, and when a reading is taken by its path alone. After a commit that leaves a judged document alone, the kept judgments of [ADR-1175](../preparation/following/1175-judge-only-the-documents-that-changed-for-staleness.md) are held to the same, and it fails when they are taken whatever HEAD is.
