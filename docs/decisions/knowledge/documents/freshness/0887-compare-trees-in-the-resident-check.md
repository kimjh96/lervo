# ADR-0887: Compare trees in the resident check

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0716](0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (section 4: the resident's range is two trees, not a line of history, and a skipped range is checked again)
Amended by: [ADR-0932](0932-check-a-lost-resident-range-from-the-covered-head.md) (points 4 and 5: a knowledge store view checks a lost range from its covered HEAD), [ADR-1064](1064-let-an-agents-confirmation-answer-the-background.md) (in a knowledge store view, the commits a turn end checked are checked again)
Related: [ADR-0687](../../store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md), [ADR-0464](../0464-report-document-drift-and-historical-documents.md)

## Context

ADR-0716 has the resident check every commit since its last checked revision. It required that revision to be an ancestor of HEAD; otherwise it recorded `history_rewritten` and restarted at HEAD, and the range between was never checked.

Since ADR-0687 the freshness stage runs in the knowledge store view. Lervo assembles that view's HEAD as a new commit on the checkout's HEAD, with the store's items on top. No such commit descends from the one before, so every move of `main` looked like a rewritten history. On 2026-12-22 this repository's view held 256 unchecked records, the bound, all `history_rewritten`; 12 more were dropped. The suspicion queue received nothing, and `lervo knowledge freshness status` said `stale 0`.

On the same day repository health said `stale: 258`. That number came from the ADR-0464 report. It counts every document, records included, whose last verified revision no longer covers HEAD or whose review interval elapsed, and the stage has not read it since ADR-0716. Two measures shared one word.

## Decision

1. **Range.** The resident compares the start's tree with HEAD's. The start needs no line of history to HEAD, only to exist in Git.
2. **Commits a turn end checked.** A path is left out when only such commits changed it. Commits on either side of the merge base count, because a start that is no ancestor left its own changes behind.
3. **What went back.** A document and what it names can change together, and then one of them alone goes back. A document that differs from the start is suspect when an unchecked commit put back what it names. A document an unchecked commit put back is suspect when what it names still differs.
4. **Skipped ranges.** A check starts at the oldest unchecked resident start Git still holds, else at the checked revision. One success covers every later start and clears each record it covers.
5. **Reset.** The resident restarts at HEAD only when Git holds none of the starts. The gap stays as a lasting record: `history_rewritten` or `checkpoint_lost`.
6. **The assembled commit.** The stage names the view's base commit to the observation. That commit sets the whole overlay again at every move, so it is no edit of a document and settles no suspicion.
7. **One meaning of stale.** A stale document is a living document the freshness stage holds as a finding. Repository health's `stale` is that count. The ADR-0464 count is named `verificationDue` in repository health and in the lint result's `documentStaleness`.

## States, privacy, and failure meaning

- `reset` now means that no start was left to compare, not that history moved.
- An unchecked record keeps the time its start first failed, so the oldest start stays known.
- `verificationDue` is additive in repository health; null when the evaluation is missing or old. In the lint result it replaces `stale`.
- No new source text is stored.

## Consequences

- The first check after the upgrade covers everything skipped since the oldest record. On a copy of this repository's view it compared 3,078 changed paths in 7.9 seconds, recorded 190 documents, and left 0 of 256 records. The code before this decision answered `reset` on the same copy. Reading what went back named no further document there and took 7.3 seconds against 5.9 on the same busy host, one run each.
- Those suspicions meet the stage's daily token budget, so they are judged over days.

## Limits

- A change undone within the range makes no document suspect unless the document's own text differs from the start. An edit made before a change that was later undone is still queued, because the check compares order and not the text between.
- Records dropped past the bound of 256 are counted, but their starts are unknown. A start older than the oldest kept record stays unchecked.
- The `document_stale` lint notice keeps its ADR-0464 name and meaning: a living document whose verification is due.
- A repository whose view holds no freshness state has no recorded start, so its first check only records one.

## Verification

- `packages/repository-knowledge/test/document-freshness-resident-check.test.ts`: assembled commits, skipped ranges, lost starts, turn-end commits, and a document or its code going back alone.
- `packages/repository-knowledge-runtime/test/freshness-view-base.test.ts`: the stage names the view's base commit.
- `apps/cli/test/repository-health-projection.test.ts` and `packages/repository-knowledge/test/document-drift.test.ts`: the two counts.
