# ADR-0880: Count a missing back-link by the planner's own answer

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0551](0551-measure-the-document-link-web-deterministically.md) (what a missing back-link is and where it is computed), [ADR-0631](0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md) (what names a declaring record back)
Amended by: [ADR-1069](1069-keep-what-the-links-and-names-of-documents-answer-in-the-relation-web-store.md) (decision 5: what is unknown when the relation web cannot refresh)
Related: [ADR-0716](../freshness/0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md) (a proposal declares nothing yet), [ADR-0852](../../store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) (the baseline that only shrinks), [ADR-0876](0876-leave-reverse-header-lines-out-of-the-documentation-bound.md) (the documentation bound)

## Context

Two modules answered "does this document name back the record that amends it?" and disagreed.

- The health count read the link web (`document-link-web.ts`). It took only `Amends:` lines, required a Markdown link back, and counted records still `proposed`.
- The planner that writes the lines read the relation web (`missingReverseHeaders`). It skipped `proposed` records, and accepted any naming, even a number in passing in the body.

So the count held pairs that no line would ever settle. Of the 99 pairs in the baseline on 2026-12-22, 35 were never declared to the planner: 17 declared by a `proposed` record, 13 named in the header without a link, and 5 named only in the body. The health line "99 amendments not linked back" could not reach zero.

## Decision

1. **One answer.** `missingAmendmentBacklinks` lists the amendments that `reverseHeaderDeclarations` gives the planner. Health and `docs:check` read that list. `buildDocumentLinkWeb` no longer computes back-links; it keeps broken links and orphans.
2. **A header line or a Markdown link names a record back.** A plain `ADR-NNNN` in the header counts, because the header grammar resolves it. A number or path that the body only mentions does not: it does not tell a reader that the record changed this document. The planner now writes a line for these.
3. **Only an amendment in force needs a line.** A `proposed` record needs none until it is accepted (ADR-0716). A historical record's amendment needs none, as ADR-0551 already held for the count. What a historical record superseded stays superseded, so supersessions are unchanged.
4. **Only a decision record amends.** An implementation report that follows a decision writes `Contract:` for it, which the relation web stores as the same edge. It changes nothing in the decision.
5. **An unavailable relation web makes the count unknown.** It is never zero. Since [ADR-1069](1069-keep-what-the-links-and-names-of-documents-answer-in-the-relation-web-store.md) the link counts come from the same refresh, so the whole measure is unknown with `relation_web_stale`.

The change that lands this decision also writes the lines it asks for, so the baseline holds no missing back-link. A change that adds an accepted amendment without its line fails `docs:check`.

## States, privacy, and failure meaning

- `.lervo/state/link-web.json` became `schemaVersion: 2`, because version 1 counted by the earlier definition. ADR-1069 removes the file.
- The health projection leaves `missingBacklinkCount` out when it is unknown; the field was already optional.
- No event is added and no new content is stored.

## Consequences

- A new amendment that reaches `main` through a pull request carries its line. The back-link step of ADR-0852 stays for changes that reach a repository without `docs:check`.
- Accepting a proposed record makes its line due in the same change.

## Verification

- `packages/repository-knowledge/test/document-reverse-headers.test.ts` covers each way of naming back, proposed, superseded, and non-decision declarers, and a supersession by a superseded record.
- `packages/repository-knowledge/test/repository-link-web.test.ts` covers the count and a relation web that cannot refresh. `apps/cli/test/repository-health-projection.test.ts` covers the unknown wording.
- `apps/cli/test/repository-link-web-baseline.test.ts` holds this repository at zero missing back-links.
