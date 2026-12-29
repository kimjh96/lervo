# ADR-1107: Inspect a changed repository from the readings a lint keeps

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-1058](1058-lint-a-repository-from-one-scan-and-keep-its-git-histories-between-lints.md) (which commands use the kept caches)
Amends: [ADR-0842](0842-keep-only-unit-identities-in-a-querys-source-unit-cache.md) (the structural plans take unit identities too)
Amends: [ADR-0356](../../../operations/trace/0356-reuse-exact-terminal-knowledge-lifecycle-inspections.md) (what a `lervo terminal status` with no exact entry costs)
Related: [ADR-0831](0831-store-query-preparation-caches-as-keyed-shards.md), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md)
Work records: `pli_212d744b`

## Context

`lervo terminal status` keeps the lifecycle it found for the exact revision of the repository (ADR-0356). One changed file moves the revision, so the next status inspected the whole repository again. In a checkout of about 12,000 files that took 64 to 116 s and 21 to 25 s of CPU time, at load averages of 38 to 54.

In a profile of one such run, parsing every JavaScript and TypeScript file was the largest part, 23.7 s of 44 busy seconds with the profiler on. The rest was mostly reading every file, waiting for Git to list who changed each document, and the plans themselves. `lervo knowledge lint` and a query already keep the first three for the files and commits that did not change.

## Decision

`lervo terminal status` inspects from the caches that a lint and a query keep, and stores its own readings there.

- `scanConfiguredKeepingFiles` in `packages/repository-knowledge/src/configured-scan-kept-files.ts` makes the one scan of the inspection, and `apps/cli/src/terminal-knowledge-lifecycle-readings.ts` gives it and the histories below to every step. An unchanged file is not parsed. Its text is read only when a plan or the lint reads it from the scan: a document, an instruction, or a file of an agent's artifacts.
- All steps of the inspection share one set of the Git histories a lint keeps, under the same stamp (ADR-1058). A set stores only what its own run asked for. In a trial where the normalization inspection and the lint each kept a set, each dropped the other's histories, and Git was asked again on every status.
- The structural plans take units that hold only their identities. None of them reads more of a unit.

A scan whose text is deferred must give each plan what a full scan gives. Two places did not, and both are corrected where the difference arose:

- The written inventory named the deferral. `sourceWithoutText` in `packages/repository-knowledge/src/scan-snapshot-ids.ts` now leaves the mark out of the inventory as well as the snapshot IDs, because a deferred source names the same bytes as a held one.
- A layout plan rewrites every file that names a moved document. It read again only files left out for the scan budget. It now reads a deferred file too, and only when a document moves.

### Who keeps readings

Only the command does. Like `lervo knowledge lint`, it runs because someone asked for it, so it keeps its readings in a repository the owner holds too. The rule for a held repository is about an upgrade, which writes nothing there (ADR-0561), so the lint an upgrade runs itself keeps nothing (ADR-1058).

The Stop hook, the settlement worker, attention, and the recording in the background read every file and store no preparation cache, as before. The first two run under a hook's budget. Whether any of the four could keep readings was not examined here.

### Failure meaning

A cache that could not be stored is named once, code first, on the error output. The status and its exit code do not change, and the next status prepares that cache again. A cache that cannot be read counts as absent.

## Measurements

A checkout of this repository with about 12,000 files. After each one-line edit of one TypeScript file, both builds inspected the same bytes, in turns, with the recorded lifecycle removed between them. Seven edits, load average 27 to 39 around the first five and not recorded for the last two:

| Build                         | Wall time, median | Range          | CPU time, median | Range          |
| ----------------------------- | ----------------: | -------------- | ---------------: | -------------- |
| The build before this change* |            65.3 s | 39.2 to 92.9 s |           22.1 s | 21.4 to 22.6 s |
| This change                   |            19.8 s | 16.9 to 25.1 s |            7.3 s | 6.8 to 10.9 s  |

\* The commit before the runtime was split (ADR-1102), whose inspection is the same.

The slowest CPU time is the first run, which stored the histories. Both builds named the same issues and advisories after every edit. After four of the seven they differed in `activation` and `runtimeActivation`, which hold the time of the last hook, and other agents' sessions ran hooks meanwhile.

These are builds in a checkout. The times of an installed release are unknown.

## What still follows the size of the repository

Each document is read on every inspection, and the lint makes its references and staleness findings again. `pli_c0caea56` holds that. The walk looks at every file, and the structural plan builds each concept again before it compares.

## Alternatives

- **Hold every text.** It needs neither correction above, but reads more than 9,000 files that no plan asks for.
- **Keep the last lifecycle and skip the inspection.** An edit can break a link or an instruction, which is what the command is asked for.

## Verification

- `packages/repository-knowledge/test/configured-scan-kept-files.test.ts`: each plan, the normalization inspection, and the lint give the same answer from a kept scan and a full one, after an edit of code, an edit of a document, and a removal. Only the changed code file is read and parsed.
- `packages/repository-knowledge/test/repository-layout-migration.test.ts`: a deferred file that names a moved document is rewritten as from a full scan.
- `apps/cli/test/terminal-status-kept-readings.test.ts`: the inspection finds the same with and without kept readings, a second inspection asks Git for no document's authors, the recording in the background stores nothing, and each cache that could not be stored is named once.
