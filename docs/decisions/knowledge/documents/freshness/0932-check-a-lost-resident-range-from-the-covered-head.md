# ADR-0932: Check a lost resident range from the covered HEAD

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0887](0887-compare-trees-in-the-resident-check.md) (points 4 and 5: a range whose start is unknown is checked from the last HEAD that left nothing unchecked)
Related: [ADR-0716](0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md)

## Context

The resident check compares the tree of a start with HEAD's. Three kinds of range have no start to compare with: one whose start Git no longer holds (`history_rewritten`), one whose checkpoint was lost (`checkpoint_lost`), and one whose record was dropped past the bound of 256. Repository health keeps each as a gap at any age, because nothing shows that it was checked. Nothing could close such a gap either.

On 2026-12-24 this repository's store view held no unchecked record, but 22 dropped ones. An older version had dropped them without saying whose they were, so `droppedResidentCount` was null. Every later check succeeded, and the count stayed null.

Setting the count to zero, or letting it expire, would report an unchecked change as checked.

## Decision

1. **The covered HEAD.** Each knowledge store view keeps one ref, `refs/worktree/lervo/freshness-covered-head`. It names the last HEAD up to which no range of the resident was left unchecked. The resident moves it when it starts in a new view, and after each successful check that leaves no resident range, no dropped range, and a readable store. Every range lost later began at that commit or after it.
2. **One wide check.** When a view lost or dropped a range, or a damaged store may have lost one, the next check starts at the covered HEAD, also when HEAD did not move. By point 4 of ADR-0887, one success covers every later start.
3. **What closes.** Only that success removes the lost records the check began with and sets `droppedResidentCount` to 0. A range recorded or dropped while the check ran stays. `droppedCount` stays, because it says how many were dropped since the store began.
4. **A view an older version made** has no such ref. The resident writes a start only when it reads HEAD, so every start was once HEAD of that view, and Git's log of that HEAD names all of them. The first commit of a whole log therefore stands in for the ref. A log that lost its beginning, or began after a time the resident's state holds, does not.
5. **When it cannot run.** The range stays unchecked, and stays a gap, when the view has neither, or when Git no longer holds the commit.
6. **An ordinary checkout never closes one.** Its state is a folder that can be copied into another clone, and nothing there shows that the clone's history is the one that state describes. Lervo also writes no ref into the user's own checkout. A view is made and removed together with its state, and Git keeps the ref for that worktree only.
7. **Failure.** A wide check that fails is recorded with its start, as any other check is, and the next cycle tries again. A ref that could not be moved keeps the older commit, so a later check covers more, never less.

## States, privacy, and failure meaning

- The ref is private state of one view. It holds a commit name and goes with the view. No other field, state, or event is added.
- `droppedResidentCount` is now the dropped ranges no later check covered. Null still means unknown.
- The log of HEAD holds names and email addresses. Lervo reads one commit and one time from it and stores neither the log nor its people.

## Alternatives rejected

- **Read Git's log of HEAD in every checkout.** This was the first form of this decision. State copied into a new clone closed to 0 without its lost change being checked, when `unchecked.json` was damaged, when the time of the last drop was missing, or when one more range was dropped after the copy.
- **Hold the commit with a ref in the shared namespace.** It would outlast Git's clean-up, but it would stay in the user's repository after the view is gone.

## Consequences

- On a copy of this repository's store view, the first form took 11 and 18 seconds in two runs on a busy host, each with one build of the relation web. It named 216 documents, and `droppedResidentCount` went from null to 0. Open documents went from 86 to 95, because most of the others were already queued or settled. The next check answered `unchanged` in 14 ms. The start and the check are the same for an older view now.
- The wide check runs once per loss. Later checks start at the checked revision again.

## Limits

- A view's HEAD never descends from the one before, so Git keeps an earlier one only through the view's log of HEAD, 30 days by default (`gc.reflogExpireUnreachable`). Git's clean-up from another worktree does not keep a commit that only a `refs/worktree/` ref names. A loss whose wide check does not succeed within that time stays a gap.
- For a view an older version made, the 30 days began when the view was made. This repository's was made on 2026-12-03, so its 22 dropped ranges can close only when a release with this decision checks them before Git's clean-up runs after 2027-01-02. Afterwards they stay unknown.
- A checkout Lervo checks without a view keeps such a gap for good.
- A store Lervo cannot replace, such as a folder in the place of `unchecked.json`, keeps the wide check running each cycle, because its success cannot be recorded.
- Suspicion sets a damaged `sets.json` lost stay unknown (`droppedSetCount` null). This decision does not close them.

## Verification

- `packages/repository-knowledge/test/document-freshness-lost-range.test.ts`: in a view, dropped, unknown, lost, and damaged ranges close only by the check, with the ref and, for an older view, with the log. A failed check, a collected commit, a log without its beginning, state copied into a clone, and a range recorded during the check leave them open.
