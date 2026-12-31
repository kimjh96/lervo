# ADR-1177: Ask for execution evidence only when a citation needs it

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1163](../1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (an inspection and a lint of a checkout with execution events follow the kept scan)
Amends: [ADR-0840](../0840-read-the-evidence-window-apart-from-a-querys-scan.md) (a lint reads the evidence apart from its scan too)
Amends: [ADR-1107](../1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (a declaration's inspection no longer scans the execution events)
Amends: [ADR-0356](../../../../operations/trace/0356-reuse-exact-terminal-knowledge-lifecycle-inspections.md) (what an exact match compares)
Amends: [ADR-0923](../../../../operations/trace/0923-show-the-last-recorded-knowledge-lifecycle-and-record-it-in-the-background.md) (a gate takes what the resident recorded)
Amends: [ADR-1165](../../../../operations/trace/1165-name-the-moment-a-recorded-knowledge-lifecycle-describes.md) (the end of a declared turn no longer compares sources)
Amends: [ADR-0776](../../../../operations/trace/0776-read-attentions-knowledge-lifecycle-as-recorded-for-its-revision.md) (what the first inspection of an attention report reads)
Amends: [ADR-0544](../../../repository/source-intake/0544-observe-every-source-and-budget-only-retained-content.md) (the same for a lint and an inspection)
Amends: [ADR-0176](../../../../execution/verification/0176-bounded-verification-result-sources.md) (the same for a lint and an inspection)
Amends: [ADR-0177](../../../../execution/orchestration/0177-bounded-execution-event-sources.md) (the same for a lint and an inspection)
Related: [ADR-0934](../0934-plan-structural-knowledge-from-the-repository-alone.md)
Work record: `pli_27c6736b718fa04f50780eeb`

## Context

`lervo knowledge lint` and the inspection behind the lifecycle gates collected every verification result and execution event page, and gave them to the scan. That cost three things on a host where agents work:

- **The collection.** It walks and checks the whole event log. This repository had 65,518 sources, which took 3.3 s of CPU time.
- **A full scan.** ADR-1163 does not follow a kept scan that holds evidence, because the window moves with every recorded event.
- **The record.** An exact match compared a digest of all evidence. Every recorded event changed it, so a gate could hardly ever take an earlier inspection, and never the resident's, which reads no events.

Only one judgment needs evidence: whether a unit that a claim or a relation cites still exists. In the eight repositories counted on this host, no claim or relation cited a unit outside the repository.

## Decision

1. The scan of an inspection holds the repository alone, and so does that of `lervo knowledge lint`. Both follow the kept scan whether or not the checkout has execution events (`packages/repository-knowledge/src/configured-scan-kept-files.ts`).
2. `EvidenceWhenCited` in `packages/repository-knowledge/src/evidence-when-cited.ts` holds the way to collect the evidence. Impact analysis asks it for the cited units that the scan does not hold, as a query does (ADR-0840). The first ask collects the window, and later ones use the same. Without an ask nothing is collected.
3. `apps/cli/src/knowledge-lint-command.ts`, `apps/cli/src/terminal-lifecycle-inspection.ts`, and `apps/cli/src/terminal-declaration-command.ts` give it to their lint and inspection.
4. A recorded lifecycle says whether its inspection asked for evidence (`evidenceAsked` in `apps/cli/src/terminal-knowledge-lifecycle-cache.ts`), instead of naming all of it. An inspection that did not ask answers the same whatever is recorded later, so an exact match and the end of a declared turn take its entry. An entry that asked is taken by neither. A report shows either, as before.
5. The resident still reads no events. It gives an inspection a window that holds nothing, so an entry of its own that needed evidence says that it asked, and a gate inspects for itself.

Commands that write knowledge, such as `lervo migrate knowledge`, still scan the evidence with the repository.

## Measurements

CPU time in ms of a new process, with the 65,518 evidence sources of this repository's registered checkout. One document was edited before each run. Source bundles, medians and ranges; the two builds ran in blocks, because another bundle starts its caches over. The load average was 21 to 46.

| Command                                         |  Files | Before                 | After                  | Runs of each |
| ----------------------------------------------- | -----: | ---------------------- | ---------------------- | -----------: |
| inspection, nothing recorded for the files      | 12,454 | 6,333 (6,040 to 6,626) | 1,973 (1,910 to 2,092) |      2 and 3 |
| inspection after the resident recorded the same | 12,454 | 6,087 (6,020 to 6,930) | 510 (484 to 530)       |      3 and 4 |
| lint                                            | 12,454 | 6,245 (6,056 to 6,348) | 1,841 (1,802 to 1,848) |            3 |
| lint                                            | 24,792 | 8,469 (8,465 to 8,611) | 2,713 (2,615 to 2,805) |            3 |

Both builds found the same issue code and number of advisories in each inspection, and the same number of issues in each lint. The second row needs the correction of `pli_5ff4a136f317f2e84d65ced5` too. The build before this change ran without it, so nothing was recorded there; its digest of 65,518 sources could not have matched the resident's digest of none either. An inspection at 24,792 files is not in the table, because the capture of the repository revision refuses that many.

The time in an installed release is unknown.

## Limits

- One claim or relation that cites a unit the repository no longer holds makes each lint and each gate collect the whole window again, 3.3 s here, and that grows with the event log. The resident's record then answers no gate. `pli_60cdaa13866bfbabaf4ad207` holds what still grows in a check.
- The lint still grows with the number of files. `pli_54fbaf8dd203c55b38d4aa08` holds the parts of the scan, and `pli_60cdaa13866bfbabaf4ad207` the rest.
- `skippedForBudget` and the coverage of a lint describe the repository alone. Evidence used to take a share of the budget: 9,143 of the sources here were skipped, which made a lint report a partial scan.
- A window that cannot be read, or that breaks its contract, fails a lint only when it is asked.
- Only claims and relations ask. A concept that a person wrote with an evidence unit as its source reads as stale in a lint, as it already did in a query. None was found in the eight repositories.
- An earlier release does not read an entry of this one. After a rollback the next gate, or the first attention report, inspects once.

## Failure and privacy

No event or failure code is added. The entry loses a digest and gains one boolean.

## Alternatives

- **Follow the kept scan and add the evidence to it.** It would save the scan and not the collection, and each recorded event would still end the record.
- **Keep the collected window between commands.** The window would have to be brought up to date for a question that nobody asks here.

## Verification

- `packages/repository-knowledge/test/evidence-when-cited.test.ts` compares every lint with one whose scan holds the evidence: with no citation, after an edit, with a claim whose unit the window holds, and after the window lost it. It counts the collections, and shows that an unreadable window fails only the lint that asks.
- `apps/cli/test/terminal-knowledge-lifecycle-recording.test.ts`: a gate takes the resident's record without a scan or a collection, until a claim cites a missing unit.
- `apps/cli/test/terminal-knowledge-lifecycle-cache.test.ts`: an entry that asked, or does not say, answers no gate, and a report still shows it.
- `apps/cli/test/operating-attention-lifecycle-evidence.test.ts`: attention inspects, and later shows what was recorded, without collecting an event.
- Eight planted faults were tried, and these tests caught seven. The eighth, collecting again at every ask, was missed. It now has a test of its own, which catches it.
