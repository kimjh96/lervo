# ADR-0940: Keep a settled suspicion settled when its set is dropped

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0716](0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (which suspicion sets the store lets go of first)
Amended by: [ADR-1064](1064-let-an-agents-confirmation-answer-the-background.md) (an answer is also written into the entry that asks), [ADR-1125](answers/1125-ask-every-waiting-suspicion-of-a-document-in-one-question.md) (when a newer entry covers an open one), [ADR-1137](answers/1137-let-an-agent-answer-what-the-background-asks.md) (decision 1: an entry whose every reason is answered covers no older one)
Related: [ADR-0932](0932-check-a-lost-resident-range-from-the-covered-head.md) (the lost ranges of the same store)

## Context

The newest suspicion set that decides a document wins, so an older open entry stays in the store behind the newer entry that settled it. The store keeps at most 512 sets. Past that bound it dropped every fully settled set before any set with an open entry, and it expired settled sets after 30 days.

Both rules removed the answer and kept the question. When the settling set left first, the older open entry was the newest again, and Lervo asked about a document that had been updated or confirmed.

A read-only count on 2026-12-24 showed how often the order matters:

| Store view | Sets | Every entry answered by a newer set | Sets with an open entry | Holding something no newer set answers | Without documents | Dropped so far |
| ---------- | ---- | ----------------------------------- | ----------------------- | -------------------------------------- | ----------------- | -------------- |
| axli       | 512  | 493                                 | 477                     | 7                                      | 12                | 3,885          |
| lervo      | 58   | 45                                  | not counted             | 13                                     | not counted       | 0              |

In axli, 477 of 512 sets looked open, so the bound removed nearly every new settled set, although 493 sets no longer decided anything. The store also counted a dropped set the same way whether it held an open suspicion or none.

## Decision

1. **Covered entries.** An entry is covered when a set of a later time names its document, and, if the entry could decide the document, a later set decides it. Neither reader of the queue looks at a covered entry. Sets of one time do not cover each other, because one turn can check two checkouts.
2. **Order past the bound.** First go the sets whose entries are all covered, then the other sets with nothing open, each oldest first.
3. **An answer outlives its question.** A set that settled a suspicion stays while an older set that is kept still holds that document open. This holds past the bound and at 30 days.
4. **Open suspicions go last and are counted.** Only when no answered set is left does the oldest open set go. The suspicions still open in it are added to `droppedOpenSuspicionCount`.
5. **A set without documents** says that its commits were checked. It covers nothing, so its age decides.

`retainDocumentFreshnessSuspicionSets` in `document-freshness-suspicion-retention.ts` owns this order.

## States, privacy, and failure meaning

- `droppedOpenSuspicionCount` is a new field of `sets.json` and of the queue's health in the cycle record. It is a count and holds no path or text.
- Null means unknown: an older version dropped sets without saying what they held, a set could not be read, or the store was damaged. It is never shown as 0.
- `droppedSetCount` keeps its meaning. `lervo knowledge freshness status` shows the new count beside it, and only when sets were dropped.
- The repository health projection does not carry the new count.

## Alternatives rejected

- **Raise the bound.** The same order would fail later, and every read of the file would cost more.
- **Settle the older entries when a newer set answers them.** It would rewrite what an earlier turn recorded, and a crash between the two writes would still leave the old order.
- **Drop the oldest set, whatever it holds.** It would lose open suspicions while answered sets stay.

## Consequences

- A store at its bound now keeps its open suspicions and recent answers, and drops the sets nothing reads.
- A store with an unusual history can hold an answered set for longer than 30 days, for as long as the older question stays. The bound of 512 still holds.
- Suspicions an older version already reopened or lost do not come back. axli's 3,885 dropped sets keep an unknown open count.

## Verification

- `packages/repository-knowledge/test/document-freshness-suspicion-retention.test.ts`: the order, the 30-day case, two checkouts of one turn, the counts, and stores of older versions. One test compares the queue's answers before and after retention. 6 of its 12 tests fail with the earlier order.
- `apps/cli/test/knowledge-freshness-format.test.ts`: the new count, and unknown for an older store.
- Not measured yet: a store at its bound under an installed release.
