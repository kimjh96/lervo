# ADR-0944: Read a link from the root of another place as outside the repository

Status: `accepted`
Decision date: 2026-12-24
Amends: [ADR-0558](0558-treat-never-tracked-path-mentions-as-not-removed.md) (a link was never `neverTracked`), [ADR-0463](../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md) (which links count as missing)
Related: [ADR-0464](../0464-report-document-drift-and-historical-documents.md), [ADR-0735](0735-retry-freshness-debt-only-for-a-finding-the-stage-still-observes.md)

## Context

A Markdown link that starts with `/` resolves from the repository root. Review notes written by an agent often link the file they discuss by its place on the machine, for example `/Users/someone/project/data/state.py:133`. Lervo read that as the repository path `Users/someone/project/data/state.py:133`, found nothing there, and reported a removed target.

No history exists for such a target, so the model has no evidence and answers that it needs the owner's input, which the candidate check rejects. In argo, between 2026-12-23T13:12Z and 2026-12-24T14:32Z, that was the answer behind 10 of 11 rejected candidates. No candidate was applied, the zero-success hold stopped the rest of the day, and the stale count stayed at 8.

## Decision

1. An unresolved link leads **outside** the repository when it is written from the root, has more than one segment, and its first segment does not exist at the repository root. The reference then carries `outside: true`.
2. An outside link whose target no commit ever contained is `neverTracked`, like a path mention under ADR-0558. It is not stale evidence. The link may carry a position after a colon in its last segment, such as `state.py:133`, so history is asked about the target with and without it, and one tracked answer keeps the link missing.
3. Every other missing link stays missing: a relative link, a link such as `/docs/typo.md` whose first segment exists, a lone segment such as `/guide.md`, and a target that some commit contained.
4. A target linked both from the root and relative to the document is a repository link.
5. The output check exempts only the outside links that the source finding already recorded, so an edit cannot add one.
6. `outside` is present only when true, so other findings keep their digest.

Lint still reports these links as unresolved, because it describes the current tree.

## Alternatives

- **Recognize machine paths by prefix**, such as `/Users` or `/home`. That is a list to extend for each system. The repository's own top level and history already answer the question.
- **Rewrite the link to the repository file with the same ending.** In argo 996 of 1,013 such links have one, but the note may describe another copy or revision, and nobody asked for the edit.

## Consequences

- A read-only count over the tracked Markdown files of five repositories on 2026-12-24, before any policy or history filter: in argo, 151 of 438 documents had a missing reference or an outside link, and 11 have a missing reference now. In lervo, axli, flemo, and plen no document changes, because none has such a link.
- One history lookup of 128 such targets took 0.04 to 0.06 seconds in argo.
- A mistyped first directory in a root link, such as `/dcos/guide.md`, is no longer raised as stale. Lint still reports it.

## Verification

`packages/repository-knowledge/test/document-freshness-reference-history.test.ts` covers each case of the decision, the output check, and an observation in a real repository, where links to a file of a wholly removed directory stay missing with and without a position.

Not yet measured: argo's cycle on an installed release.
