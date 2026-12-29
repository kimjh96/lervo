# ADR-1103: Let go of a split's parts once its source is written whole again

Status: `accepted`
Decision date: 2026-12-29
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

1. **A part lives as long as a split holds it.** A split holds its parts while its source has the text the split gave it, or any text that links to at least one of the parts. A part that several records name needs one of them to hold it. A part can be the source of a split of its own, so letting go of it lets go of its parts.
2. **A source that is gone lets go of its parts only when a commit removed it.** The store still has a proposal for the source then, and that proposal is no longer pending. A source that a pending proposal removes, or that no proposal names, keeps its parts, because nothing shows that the split was undone.
3. **The view's base leaves such parts out.** `packages/repository-knowledge/src/document-normalization-split.ts` decides, and `packages/repository-knowledge-runtime/src/knowledge-store-view-split-parts.ts` reads the records and the sources.
4. **The sync withdraws the parts this checkout proposed.** It does so in one store version, only while the store still holds what it read. If another writer changed one, nothing of that version is stored and the next sync decides again. A part another checkout proposed stays stored, because that checkout's commit may still hold the split.
5. **A base commit takes the date of the commit it is built on.** The same base is still the same commit.

## States, privacy, and failure meaning

No event, state, or failure code is added. A withdrawal is a store version that removes the proposal items, as when harvest replaces a proposal whose base moved. It is neither `declined` nor `applied`: nobody judged the text.

## Consequences

- The source's own text is not touched. What a part said is in the committed source, in the text its owner chose. The withdrawn bytes stay in the store's history.
- A freshness edit made on a part goes with it. If the committed source has the same fault, freshness asks about the source.
- The source is pending for normalization again, and its new split can use the old paths.
- A source rewritten by hand that links to one part keeps all of them.

## Implementation limits

- Between the commit and the next sync, a session can still be offered an outdated part. While upkeep is stopped, that lasts until it runs again.
- A view built before this change keeps the old date until its base next moves.

## Verification

- `packages/repository-knowledge/test/document-normalization-split.test.ts`: the decision, including nested splits and a part two splits name.
- `packages/repository-knowledge-runtime/test/knowledge-store-view-split-parts.test.ts`: the view and the store after a commit applies, edits, rewrites, or removes the source; a second split; another checkout's part; a race; and the date.
- Read-only replay on the four repositories of the owner's Mac, 2026-12-29: exactly the 15 outdated parts leave the first repository's base, and none leaves the others. Building the base took no longer than before.
- After a release holds this change: the freshness findings about those parts are gone and its next split is applied. Not measured yet.
