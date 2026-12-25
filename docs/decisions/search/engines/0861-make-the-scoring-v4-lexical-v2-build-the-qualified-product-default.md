# ADR-0861: Make the scoring-v4 Lexical v2 build the qualified product default

Status: `accepted`  
Date: 2026-12-20  
Amends: [ADR-0328](0328-make-qualified-lexical-v2-the-product-default.md) (which Lexical v2 build the product default binds)  
Related: [ADR-0852](../../knowledge/store/0852-name-why-owner-discipline-goes-unchecked-and-rebuild-each-check-where-it-is-owned.md) §8, [ADR-0353](../../execution/providers/hooks/0353-remove-redundant-terminal-query-admission.md), [Find evidence](../../../evidence/quality/knowledge-query-find-2026-12-18.md), pli_8766e5d878d5269023b1f2fe

## Context

ADR-0852 §8 changed the Lexical v2 phrase branch: it now weighs a term by the inverse document frequency and length normalization the other branches use. That change is a new adapter build, `sebuild_ccfd39a98bf598a9fa93b344` (implementation revision 7, scoring v4). ADR-0328 binds the product default to exact shipped builds, so the qualification that named `sebuild_e9f2ac9398b0f58d03143e7a` no longer described what ships.

Review found three gaps. The pinned build and qualification in tests and documentation still named the old build. A repository that had selected the scoring-v3 plan `srplan_317d592259ccbf6029f534f5` would no longer resolve to the default. No test showed that rarity or length alone changes an order the phrase branch decides.

## Decision

- The scoring-v4 build becomes the product default. Its qualification, `spqual_c3cb49b22c53cd531c856aa2`, adds this decision and the sha256 of the Find evidence's labelled turns (`packages/repository-context/test/fixtures/find-labelled-turns.json`) to what it content-binds. A test fails when the fixture changes and the qualification does not.
- The labelled turns are the gate this build passed: on them, the reviewer sample's governing documents in the top 20 rose from 33 to 47 of 60, and the edited-canon turns stayed at 7 of 9.
- `srplan_317d592259ccbf6029f534f5` joins the superseded plans, so a repository that selected it resolves to the current default, as one that selected the plan ADR-0353 replaced did.
- Three adapter tests isolate the phrase branch: in each corpus every other branch ties the two documents or puts first the one the phrase branch puts second, so the order changes only through the phrase branch's term rarity, document length, or rarest term in the phrase.

## Consequences

- Product composition, CLI queries, and managed context rank with the scoring-v4 build without repository-specific evaluation.
- The superseded plan list holds two of its eight entries.
- Historical evidence that names the old build stays as recorded.

## Rejected alternatives

- **Keep the old build as the default and ship scoring v4 as a candidate.** The Find evidence measured the change on the owner's own labelled turns, and a candidate would leave every repository on the weaker order.
- **Record this in ADR-0852.** Which build the product default binds is a search-engine decision; ADR-0852 owns why the change was made.
