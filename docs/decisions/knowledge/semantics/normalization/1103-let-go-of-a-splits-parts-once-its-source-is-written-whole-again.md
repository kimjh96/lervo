# ADR-1103: Let go of a split's parts once its source is written whole again

Status: `accepted`
Decision date: 2026-12-29
Amended by: [ADR-1181](../../store/delivery-evidence/1181-end-an-overtaken-document-proposal-with-a-recorded-reason-and-carry-what-still-merges.md) (each withdrawn proposal records why it ended)
Related: [ADR-1029](1029-never-normalize-a-document-the-store-harvest-refuses.md), [ADR-0912](../../repository/entrypoints/0912-rebind-the-instruction-bridge-in-the-change-that-rewrites-its-entrypoint.md)

## Context

Normalization can split a long document: it rewrites the source as an index and writes the parts as new files. Under store authority each file is its own proposal, bound to the committed bytes it replaces. The source's proposal ends when a commit changes the source. A part replaces nothing, so its base is "absent", and it stays pending whatever happens to its source.

A person who edits the source before the split is applied therefore leaves a view that holds the new full text beside parts of the old one. Every reader there takes the parts for living documents. Freshness asks about them, the next split of the source cannot use their paths (`destination_exists`), and after seven days they are offered to every session.

Read-only count over the views on the owner's Mac, 2026-12-29:

| Repository | Splits whose parts only the view holds | Of those, source committed whole again | Outdated parts |
| ---------- | -------------------------------------- | -------------------------------------- | -------------- |
| First      | 3                                      | 2                                      | 15             |
| Second     | 4                                      | 0                                      | 0              |
| Lervo      | 0                                      | 0                                      | 0              |

Seven of the first repository's freshness findings were about those outdated parts.

The base commit of a view was also dated 2000-01-01, to make the same base the same commit. The staleness report ages a document by its last commit, so it called every document that a pending proposal sets overdue for review: 22 of the 27 it listed in the first repository.

## Decision

1. **A split holds its parts while its source leaves text to them.** The source does so when it has the text the split gave it, or when it names a part: by its file name, or by a folder the source is not in. The form of a link does not matter. A part that several records name needs one of them to hold it. A part can be the source of a split of its own, so letting go of it lets go of its parts.
2. **A split is undone only on evidence.** The parts can be the only copy of what they say, so anything that does not show otherwise keeps them. The source's text now must leave nothing to them, and:
   - no version of the source that a commit held since the text the split was made of leaves text to them. A commit that took the split keeps its parts, whatever a later one says. When a shallow history ends before that text, nothing is known and the parts stay;
   - no local or remote branch holds such a version in a commit that the checkout's own history lacks. A pull request takes each proposal as its own change, so one can hold the index while the default branch still holds the whole source, and its merge can bring the index later. The branch that keeps the view's base is left out, because it holds every split that waits. While the delegation that names this branch cannot be read, the parts stay. In a shallow clone what the branches hold is not known, and the parts stay;
   - when the source is gone, no committed Markdown file names a part, and a proposal for the source is still stored. Otherwise nothing tells why it is gone;
   - when another proposal for the source waits, an ended proposal of the split is stored beside it. Otherwise the waiting text can be the split's own, edited since.
3. **The view's base leaves the parts of an undone split out.** `packages/repository-knowledge/src/document-normalization-split.ts` decides what a text leaves to the parts, and `packages/repository-knowledge-runtime/src/knowledge-store-view-split-parts.ts` reads the records, the proposals, and the history.
4. **An undone split is withdrawn whole.** The sync removes the source's ended proposal and the parts in one store version, only while the store still holds what it read. If another writer changed one, nothing of that version is stored and the next sync decides again. Past 200 items the source's proposals go first, so an interruption never leaves one whose parts are gone. A proposal of another checkout stays stored, and so do the parts that its proposal for the source needs.
5. **A base commit takes the date of the commit it is built on.** The same base is still the same commit.

## States, privacy, and failure meaning

No event, state, or failure code is added. A withdrawal is a store version that removes the proposal items, as when harvest replaces a proposal whose base moved. It is neither `declined` nor `applied`: nobody judged the text.

## Consequences

- The source's own text is not touched. What a part said is in the committed source, in the text its owner chose. The withdrawn bytes stay in the store's history.
- A commit that rewrote the source can be reverted, or not reach the base branch for a while. The split is gone by then, so nothing offers an index whose parts are nowhere. The source is whole and waits for normalization again, which costs another provider call.
- A freshness edit made on a part goes with it. If the committed source has the same fault, freshness asks about the source.
- The source is pending for normalization again, and its new split can use the old paths.
- A source rewritten by hand that names one part keeps all of them. So does one that only happens to hold a part's file name, which leaves outdated parts in the view as before.
- The history of a source is read only when its text leaves nothing to the parts, and only back to the text the split was made of. The branches are read after that, and only for the commits the checkout's history lacks.
- A branch that took the split and is never merged keeps the outdated parts in the view until the branch is gone.

## Rejected alternatives

- **Withdraw only the parts.** The first version of this change did. The source's proposal stayed stored, and became pending again when the commit was reverted or before it reached the base branch. A pull request was then offered the index alone, and applying it would have lost the text.
- **Keep everything stored and only leave the parts out where they are read.** Each reader of proposals would have to decide the same, the commit gate with its 1.5 seconds included. A new split replaces the source's record, after which nothing would name the old parts and they would return.
- **Read the source's links.** Titles, angle brackets, references, root paths, folders, code, and HTML each need their own case, and a form nobody listed loses the parts.

## Implementation limits

- An index that its author changed so that it names no part, committed before the split's own text ever was, reads as a rewrite. The parts then leave with their split. So does an index that links parts in its own folder without their file extension, such as `./first`.
- A branch counts only once the checkout holds its commit. An index that was applied and not committed yet, that is committed on no branch, or that was pushed from another clone and not fetched is not seen.
- When the default branch rewrote the source and then went back to the text the split was made of, the search ends there. A merged branch that took the split before that, and whose merge names no part, is not found.
- Between the commit and the next sync, a session can still be offered an outdated part. While upkeep is stopped, that lasts until it runs again.
- A view built before this change keeps the old date until its base next moves.

## Verification

- `packages/repository-knowledge/test/document-normalization-split.test.ts`: what a text leaves to the parts, in eleven forms, and which parts go, nested splits and a part two splits name included.
- `packages/repository-knowledge-runtime/test/knowledge-store-view-split-parts.test.ts`: the view and the store after a commit applies, edits, renames, rewrites, or removes the source; a rewrite not pushed yet, reverted, or reset; a cut-off history; a second split; another checkout's proposals; an index that only a local or a remote branch holds, its later merge, and its removal; the view's own branch; a race; and the date.
- Read-only replay on the four repositories of the owner's Mac, 2026-12-29: exactly the 15 outdated parts leave the first repository's base, with the 2 proposals for their sources, and none leaves the others. The time to build a base was compared in turn at a load average above 50 and varied by more than any difference between the two versions, so the cost of reading the two sources' history is unknown there.
- After a release holds this change: the freshness findings about those parts are gone and its next split is applied. Not measured yet.
