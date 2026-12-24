# ADR-0932: Check a lost resident range from the first HEAD

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0887](0887-compare-trees-in-the-resident-check.md) (points 4 and 5: a range whose start is unknown is checked from the first commit the checkout's HEAD named)
Related: [ADR-0716](0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md)

## Context

The resident check compares the tree of a start with HEAD's. Three kinds of range have no start to compare with: one whose start Git no longer holds (`history_rewritten`), one whose checkpoint was lost (`checkpoint_lost`), and one whose record was dropped past the bound of 256. Repository health keeps each as a gap at any age, because nothing shows that it was checked. Nothing could close such a gap either.

On 2026-12-24 this repository's store view held no unchecked record, but 22 dropped ones. An older version had dropped them without saying whose they were, so `droppedResidentCount` was null. Every later check succeeded, and the count stayed null.

Setting the count to zero, or letting it expire, would report an unchecked change as checked.

## Decision

1. **The first HEAD.** The resident writes a start only when it reads HEAD, so every start was once HEAD of that checkout. Git's log of that HEAD names all of them. The first entry of a whole log starts from no commit. The commit it names is at or before every start.
2. **One wide check.** When a range was lost or dropped, or a damaged store may have lost one, the next check starts at that first commit, also when HEAD did not move. By point 4 of ADR-0887, one success covers every later start.
3. **What closes.** Only that success removes the resident's lost records and sets `droppedResidentCount` to 0. `droppedCount` stays, because it says how many were dropped since the store began. A range dropped while the check ran stays counted.
4. **When it cannot run.** The range stays unchecked, and stays a gap, when the log is missing, its beginning expired, Git no longer holds the first commit, or the log began after a time the resident's state holds. The last case is a checkout made again around older state.
5. **Failure.** A wide check that fails is recorded with its start, as any other check is, and the next cycle tries again.

## States, privacy, and failure meaning

- No field, state, or event is added. `droppedResidentCount` is now the dropped ranges no later check covered. Null still means unknown.
- The log of HEAD holds names and email addresses. Lervo reads one commit and one time from it and stores neither the log nor its people.

## Consequences

- On a copy of this repository's store view, the wide check took 11 and 18 seconds in two runs on a busy host, each with one build of the relation web. It named 216 documents, and `droppedResidentCount` went from null to 0. Open documents went from 86 to 95, because most of the others were already queued or settled. The next check answered `unchanged` in 14 ms.
- The wide check runs once per loss. Later checks start at the checked revision again.

## Limits

- Git expires log entries after 90 days by default. A view older than that has no whole log, so a range it loses stays a gap.
- A store Lervo cannot replace, such as a folder in the place of `unchecked.json`, keeps the wide check running each cycle, because its success cannot be recorded.
- Suspicion sets a damaged `sets.json` lost stay unknown (`droppedSetCount` null). This decision does not close them.

## Verification

- `packages/repository-knowledge/test/document-freshness-lost-range.test.ts`: dropped, unknown, lost, and damaged ranges close only by the check; a failed check, a log without its beginning, and state older than the log leave them open.
