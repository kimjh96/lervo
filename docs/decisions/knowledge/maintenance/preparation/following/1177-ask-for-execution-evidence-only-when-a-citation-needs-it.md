# ADR-1177: Ask for execution evidence only when a citation needs it

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-1163](../1163-follow-the-changes-of-a-kept-scan-in-an-inspection.md) (an inspection and a lint of a checkout with execution events follow the kept scan)
Amends: [ADR-0840](../0840-read-the-evidence-window-apart-from-a-querys-scan.md) (a lint reads the evidence apart from its scan too)
Amends: [ADR-1107](../1107-inspect-a-changed-repository-from-the-readings-a-lint-keeps.md) (a declaration's inspection no longer scans the execution events)
Amends: [ADR-0356](../../../../operations/trace/0356-reuse-exact-terminal-knowledge-lifecycle-inspections.md) (what an exact match compares)
Amends: [ADR-0923](../../../../operations/trace/0923-show-the-last-recorded-knowledge-lifecycle-and-record-it-in-the-background.md) (a gate takes what the resident recorded)
Amends: [ADR-1165](../../../../operations/trace/1165-name-the-moment-a-recorded-knowledge-lifecycle-describes.md) (the moment holds the recorded judgments too, and the end of a declared turn no longer compares sources)
Amends: [ADR-0776](../../../../operations/trace/0776-read-attentions-knowledge-lifecycle-as-recorded-for-its-revision.md) (the first inspection of an attention report reads no events)
Amends: [ADR-0544](../../../repository/source-intake/0544-observe-every-source-and-budget-only-retained-content.md) (the same for a lint and an inspection)
Amends: [ADR-0176](../../../../execution/verification/0176-bounded-verification-result-sources.md) (the same for a lint and an inspection)
Amends: [ADR-0177](../../../../execution/orchestration/0177-bounded-execution-event-sources.md) (the same for a lint and an inspection)
Related: [ADR-0934](../0934-plan-structural-knowledge-from-the-repository-alone.md)
Amended by: [ADR-1180](1180-name-all-generated-knowledge-in-a-recorded-lifecycles-moment.md) (a review date that passes and a lost concept file end an entry), [ADR-1199](1199-answer-a-cited-unit-from-an-index-of-the-evidence-window.md) (a lint that asks reads the events recorded since the last ask, not the whole window)
Work record: `pli_27c6736b718fa04f50780eeb`

## Context

`lervo knowledge lint` and the inspection behind the lifecycle gates collected every verification result and execution event page, and gave them to the scan. That cost three things on a host where agents work:

- **The collection.** It walks and checks the whole event log. This repository had 65,518 sources, which took 3.3 s of CPU time.
- **A full scan.** ADR-1163 does not follow a kept scan that holds evidence, because the window moves with every recorded event.
- **The record.** An exact match compared a digest of all evidence. Every recorded event changed it, so a gate could hardly ever take an earlier inspection, and never the resident's, which reads no events.

Only one judgment needs evidence: whether a unit that a claim or a relation cites still exists. Its findings (`claim_evidence_*` and `relation_evidence_*`) are all warnings. An inspection takes only the errors, the coverage, and the document drift of a lint, so evidence never changed its answer, except when collecting it failed. In the eight repositories counted on this host, no claim or relation cited a unit outside the repository.

## Decision

1. The scan of an inspection holds the repository alone, and so does that of `lervo knowledge lint`. Both follow the kept scan whether or not the checkout has execution events (`packages/repository-knowledge/src/configured-scan-kept-files.ts`).
2. `lervo knowledge lint` still answers for cited evidence. `EvidenceWhenCited` in `packages/repository-knowledge/src/evidence-when-cited.ts` holds the way to collect it. Impact analysis asks it for the cited units that the scan does not hold, as a query does (ADR-0840). The first ask collects the window, and later ones use the same. Without an ask nothing is collected. Since ADR-1199 an index answers first, and the window is collected only when that index cannot.
3. An inspection gets no evidence at all: not for a gate, a declaration, an attention report, or the resident. Its lint reads none (`apps/cli/src/terminal-knowledge-lifecycle-steps.ts`).
4. A recorded lifecycle no longer names the evidence. An exact match and the end of a declared turn therefore take an entry whoever recorded it, the resident included, however many events followed.
5. The moment of an entry (ADR-1165) also names what was judged of the documents outside the revision: their freshness assessments, their route classifications, and the classifier's broken answers. An inspection reads all three, and each can arrive while no file changes. `packages/repository-knowledge/src/recorded-judgments.ts` makes one digest of them, and `apps/cli/src/inspected-moment.ts` joins it to that of the files outside the revision. A recording compares it before and after as well.
6. A checkout that reads another checkout's entry compares that checkout's judgments, because the entry rests on them. A linked worktree holds none of its own.

Decision 5 closes a gap that the digest of all evidence had hidden. A verdict on a document's place makes a layout plan that was ready need a review. No coordinate named it, but the next recorded event ended the entry anyway. Without that digest a gate would have passed on the answer from before the verdict. Nari found it while reviewing the first version of this decision.

Commands that write knowledge, such as `lervo migrate knowledge`, still scan the evidence with the repository. `lervo upgrade` plans with that scan and lints after it, and both take one scan (ADR-0582). Its lint therefore reads the evidence in the scan as well (`lintEvidence` in `apps/cli/src/knowledge-command.ts`). In the first version it did not, and an upgrade with nothing left to apply scanned the repository twice.

## Measurements

CPU time in ms of a new process, with the 65,518 evidence sources of this repository's registered checkout. One document was edited before each run. Source bundles, medians and ranges; the two builds ran in blocks, because another bundle starts its caches over. The load average was 21 to 46.

| Command                                         |  Files | Before                 | After                  | Runs of each |
| ----------------------------------------------- | -----: | ---------------------- | ---------------------- | -----------: |
| inspection, nothing recorded for the files      | 12,454 | 6,333 (6,040 to 6,626) | 1,973 (1,910 to 2,092) |      2 and 3 |
| inspection after the resident recorded the same | 12,454 | 6,087 (6,020 to 6,930) | 510 (484 to 530)       |      3 and 4 |
| lint                                            | 12,454 | 6,245 (6,056 to 6,348) | 1,841 (1,802 to 1,848) |            3 |
| lint                                            | 24,792 | 8,469 (8,465 to 8,611) | 2,713 (2,615 to 2,805) |            3 |

Both builds found the same issue code and number of advisories in each inspection, and the same number of issues in each lint. The numbers were taken with the first version of this decision, in which an inspection held evidence that nothing asked for. In this version an inspection after the resident recorded the same took 501 ms (489 to 518, 4 runs, load 39). One with nothing recorded took 2,179 and 2,193 ms (medians of 4 runs each), where the first version took 2,252 and 2,206 ms in blocks taken in turn (load 31 to 38). So the two versions cost the same. The second row needs the correction of `pli_5ff4a136f317f2e84d65ced5` too. The build before this change ran without it, so nothing was recorded there; its digest of 65,518 sources could not have matched the resident's digest of none either. An inspection at 24,792 files is not in the table, because the capture of the repository revision refuses that many.

The time in an installed release is unknown.

## Limits

- When this was decided, one claim or relation that cites a unit the repository no longer holds made each `lervo knowledge lint` collect the whole window again. [ADR-1199](1199-answer-a-cited-unit-from-an-index-of-the-evidence-window.md) ended that: such a lint reads the events recorded since the last ask.
- The lint still grows with the number of files. `pli_54fbaf8dd203c55b38d4aa08` holds the parts of the scan, and `pli_60cdaa13866bfbabaf4ad207` the rest.
- `skippedForBudget` and the coverage of a lint describe the repository alone. Evidence used to take a share of the budget: 9,143 of the sources here were skipped, which made a lint report a partial scan.
- A window that cannot be read, or that breaks its contract, fails a lint only when it is asked.
- Only claims and relations ask. A concept that a person wrote with an evidence unit as its source reads as stale in a lint, as it already did in a query. None was found in the eight repositories.
- An entry stayed current when a document's review date passed, and when a generated concept file was lost while the manifest that names it stayed. [ADR-1180](1180-name-all-generated-knowledge-in-a-recorded-lifecycles-moment.md) ends it in both cases.
- An earlier release does not read an entry of this one. After a rollback the next gate, or the first attention report, inspects once.

## Failure and privacy

No event or failure code is added. The entry loses the digest of the evidence. A judgments file that cannot be read enters the digest as its error code: its readers answer without it, and the entry ends once it can be read. The digest holds no path or text of a document.

## Alternatives

- **Follow the kept scan and add the evidence to it.** It would save the scan and not the collection, and each recorded event would still end the record.
- **Give an inspection the evidence when a citation asks, and say so in its entry.** This was the first version. No finding it could change reaches an inspection. One citation would have made every gate collect the window again.
- **Keep the collected window between commands.** The window would have to be brought up to date for a question that nobody asks here.

## Verification

- `packages/repository-knowledge/test/evidence-when-cited.test.ts` compares every lint with one whose scan holds the evidence: with no citation, after an edit, with a claim whose unit the window holds, after the event's content changed, and after the window lost it. It counts the collections, and shows that an unreadable window fails only the lint that asks.
- `apps/cli/test/terminal-knowledge-lifecycle-recording.test.ts`: a gate takes the resident's record without a scan, also when a claim cites a missing unit. After a verdict arrived for the same files it inspects again and finds the review the layout needs. A verdict that arrives during a recording discards it.
- `packages/repository-knowledge/test/recorded-judgments.test.ts`: the digest differs after each of the three files came, was written, could not be read, or went.
- `apps/cli/test/terminal-knowledge-lifecycle-cache.test.ts`: an entry that does not name the judgments answers no gate.
- `apps/cli/test/upgrade-knowledge-scan-reuse.test.ts`: an upgrade with nothing left to apply scans once.
- `apps/cli/test/recorded-lifecycle-moment.test.ts`: a checkout takes another's entry with that checkout's judgments.
- `apps/cli/test/operating-attention-lifecycle-evidence.test.ts`: attention inspects, and later shows what was recorded, without collecting an event.
- Eight planted faults were tried on the first version, and its tests caught seven. The eighth, collecting again at every ask, was missed and has a test of its own now. Nari planted five and found one more, a lint that asks for no unit IDs. Five faults were planted in this version, that one among them: a moment without the judgments, a moment with the judgments of the asking checkout, a digest without the assessments, and an unread file taken for an absent one. The tests caught all five.
