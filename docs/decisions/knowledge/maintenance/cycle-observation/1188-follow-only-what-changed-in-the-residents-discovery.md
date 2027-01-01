# ADR-1188: Follow only what changed in the resident's discovery

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-1045](1045-keep-what-each-document-came-to-between-convergence-discoveries.md) (a discovery no longer reads every file, and no longer makes the whole migration plan after an edit)
Amends: [ADR-1038](1038-read-the-repository-once-in-one-convergence-discovery-and-name-what-it-waits-for.md) (what the first and the closing scan of a discovery read)
Amends: [ADR-1150](../preparation/1150-answer-whether-structural-knowledge-is-current-without-making-it.md) (the answer names the entrypoints a plan would create)
Amends: [ADR-1163](../preparation/1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (the resident follows a kept scan too, and its run can abandon it)
Amends: [ADR-0825](../admission/0825-abandon-a-repository-observation-for-a-waiting-upgrade.md) (a discovery also writes the kept caches, so an abandoned one can leave entries there, and the next one follows the kept scan)
Amends: [ADR-1081](../preparation/1081-judge-an-unchanged-document-from-the-facts-an-earlier-lint-read.md) (the resident's discovery uses and keeps the stored facts too)
Amends: [ADR-1107](../preparation/1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (the resident's discovery is one more that keeps its readings)
Related: [ADR-0832](../admission/0832-yield-every-long-resident-stage-to-a-waiting-upgrade.md), [ADR-0838](../preparation/0838-keep-a-stopped-querys-file-readings-and-extractions.md), [ADR-0872](../../repository/entrypoints/0872-plan-the-instruction-bridge-after-migration-creates-agents.md)
Work record: `pli_bb68d143f0fc2ec7c1941eb0`

## Context

Convergence starts with a discovery of the repository. An unchanged repository is not observed again for up to 30 minutes (ADR-0715), but a commit, an edit, or that bound asks for a new observation, and a new one worked on the whole repository: it read every file, inspected every document's normalization from its text, made the whole structural plan to learn whether anything in it differed, and scanned once more at the end.

In 0.111 the main thread of the installed host was busy 84 to 92% of the time, and in its cycles the processor worked for about a tenth of the busy time. The rest is mostly the wait of a background process for a core at load 40 to 50, so a cycle takes about ten times the CPU time it needs. From 2026-12-30T14:42Z to 12-31T10:07Z, 92 cycles used about 4,080 s of CPU time. The steps named here were among the largest: the scan of a discovery 6%, the layout plan of its currency check 7%.

`lervo terminal` inspections and `lervo knowledge lint` had stopped doing this: they follow the scan an earlier command kept (ADR-1163) and ask whether structural knowledge is current without making it (ADR-1150). The resident did not use either.

## Decision

1. **A discovery takes its scan from the kept one.** `observeConvergenceRepository` in `packages/repository-knowledge-runtime/src/baseline.ts` calls `scanConfiguredKeepingFiles`. What an inspection asks of an unchanged document comes from its kept facts, and the concept registry and the Git histories from their caches. The caches are those of the knowledge view, shared with every other command that inspects it.
2. **The currency check asks the short question.** `inspectRepositoryKnowledgeCurrency` in `packages/repository-knowledge/src/knowledge-currency.ts` asks `inspectStructuralKnowledge` instead of making a plan. It takes either a scan alone or a scan with its kept readings, never both.
3. **The answer names the entrypoints a plan would create,** because the instruction bridge waits while `AGENTS.md` is still to be created (ADR-0872).
4. **The closing look compares snapshot IDs** from the same kept scan. It still observes every file's stamp, so a change made during the inspection is named as before.
5. **A followed scan listens to the run that abandons its scans** (ADR-0832), as a full scan does. Without this, an upgrade would wait for it.

The answers do not change: the same reasons, normalization records, source classifications, and snapshot IDs.

### What now rests on stamps

ADR-1045 refused to skip files whose times did not move, because the scan's bytes are the evidence for what follows. A kept reading is used only while the file's size, times, and inode are those it was read with, and a file written less than two seconds before it was read is not kept (ADR-0829). The byte capture that a discovery binds its work to has used the same proof since its hash cache. The verification at the end of convergence, `verifyConvergenceLifecycle`, still reads every file.

### Failure and privacy

No event, state, or code is added. A cache that cannot be stored is recorded as ADR-0838 says. A cache that cannot be read counts as absent, and the discovery then reads the repository in full.

## Measurements

A copy of this repository's knowledge view: 12,608 files, 230,887 units, 1,476 documents that wait for normalization. After each change, one process made the inspection both ways, the old one first, and compared the whole answers. CPU time in seconds, one run each, builds in a checkout, load 35 to 47:

| Change           | Before | After | Answers |
| ---------------- | -----: | ----: | ------- |
| None             |   24.3 |   4.3 | equal   |
| Edited source    |   14.0 |   4.6 | equal   |
| Edited document  |   18.0 |   6.9 | equal   |
| Added document   |   18.5 |   5.2 | equal   |
| Renamed document |   12.3 |   4.6 | equal   |
| Removed document |   12.7 |   3.9 | equal   |

"None" is the first comparison of the process, so its old way also filled what ADR-1045 keeps. Wall time fell from 64 to 175 s to 28 to 102 s, with other work on the Mac.

Unknown: the time in an installed release, and the time in the background band.

## What still follows the size of the repository

- In a trial of the same steps after an edit, the layout plan took 1.3 of 3.7 s, because this copy waits for a layout migration and the plan then compiles the repository. The normalization inspection took 0.9 s, and the plan of the instruction bridge, which always compiles once, 0.3 s.
- The listing of every folder and the stat of every file (`pli_c72fbe3de88bed5af6e30aac`).
- The byte capture of a discovery, and the scans of the stages after it: an assessment, an apply, and the verification at the end read the repository in full.

## Consequences

- The kept caches of a view are written by the resident too. In the copy they grew from 67 to 83 MB. They replace themselves and do not grow with time.
- **A discovery writes them between an edit and the next source fence,** `concept-files` among them. The [write census](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/resident-cycle/source-fences.md#durable-write-census) names them as exempt: each entry names the bytes it was read from, the repository alone rebuilds them, and no fence reads one.
- The first discovery of a new release reads everything, because the build is part of a cache's key.

## Alternatives

- **Raise the host's priority.** ADR-1038 refused it: the owner's own work comes first.
- **Keep the observation longer than 30 minutes.** It ends at every commit anyway, and `main` moves many times a day.
- **Leave out the bridge while structural knowledge is not current,** as the command's inspection does. The reasons a discovery reports would change.

## Verification

- `packages/repository-knowledge/test/knowledge-currency-kept.test.ts`: whole answers equal those of a full reading after an edited source, an edited, added, renamed, and removed document, and while `AGENTS.md` is missing. No full scan runs and no unchanged source is opened. A change made during the inspection is named. An abandoned followed scan reads no further file.
- `packages/repository-knowledge/test/structural-currency.test.ts`: the entrypoints the answer names are those a plan creates, by the short way and by the plan.
- `packages/repository-knowledge-runtime/test/baseline-discovery.test.ts` and `scan-budget-currency.test.ts`: retries, reuse, the upgrade that waits, and the refusal of a partial scan.
- `packages/repository-knowledge-runtime/test/effect-fence-sweep-harness.test.ts`: after edits that change no size, one of a concept file among them, the concepts and the currency that come from the caches equal those of a reading of every file. The two fence sweeps found the write of `concept-files` in the first CI run of this change.
- Eight faults planted one at a time each failed a test. The first run missed two: the entrypoints named by the plan, and a closing look that reads everything. A scene and a count were added for them.

After one installed day the host log is read again: CPU, busy, and wall time of `discover` and of whole cycles, with the load, beside the numbers above.
