# ADR-0805: Write reverse header lines into amended specifications

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0631](0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md) (the lines come only from a record the web knows as an ADR; a line that would push the record past the documentation bound is not written)
Amended by: [ADR-0876](0876-leave-reverse-header-lines-out-of-the-documentation-bound.md), [ADR-0930](0930-compare-each-new-decision-record-with-the-older-ones.md) (a line may also come from a difference that two model comparisons found)
Related: [ADR-0551](0551-measure-the-document-link-web-deterministically.md)

## Context

On 2026-12-09 the relation web on the Mac counted 93 missing back-links (`missingBacklinkCount`). Of these, 88 were in decision records and 5 were in specifications that a decision record amends:

- ADR-0670 and ADR-0697 amend `ade-rooms.md`.
- ADR-0678 and ADR-0730 amend `ade-sessions.md`.
- ADR-0737 amends `work-records.md` in the knowledge specifications.

The document lifecycle gives each of these a `mechanical` reason, which says a deterministic edit settles it. ADR-0631 writes that edit only into a record the web knows as an ADR, so no mechanism settles the 5 specification reasons. They stay suspect forever, and the count never reaches zero.

ADR-0631 also refuses a line that would push a record past the documentation bound of 16,384 bytes or 240 lines, so that a long record never fails the documentation check. All 5 specifications are already past that bound, from 48,790 to 96,219 bytes. The check does not bound them: `scripts/quality/check-docs.mjs` applies the bound to entrypoints, lifecycle documents, decision records, migrations, and top-level `docs/specs` and `docs/research` pages only, and it only checks links in `docs/specifications`.

## Decision

1. **Any current document an ADR amends.** The reverse lines are written into any document the web holds that is not historical and has a `Status:` line, such as a specification. The declaring record must still be an ADR, and each target stays a relative link labeled `ADR-NNNN`. Every other rule of ADR-0631 holds: insert-only, no provider call, the header grammar check, the canonical roots of the delegation, and at most 8 documents per cycle.
2. **Header slot.** The lines also go after an `As of:` line, the date line that specifications carry under `Status:`.
3. **The bound applies to a document within it.** A line is refused when the document is within 16,384 bytes and 240 lines and the line would push it past either. A document already past the bound is one the documentation check does not bound, so the line cannot make that check fail. ADR-0876 replaces this item: the bound no longer counts the links that Lervo writes, so no line is refused for it.
4. **Commit subject.** A specification is named by its file name: `docs: add reverse header lines to ade-rooms.md`. A decision record keeps `docs: add reverse header lines to ADR-NNNN`.

## States, privacy, and failure meaning

- No new event or state. `DocumentFreshnessMechanicalEdit.adr` becomes `string | null`; null means the document is not a decision record. A candidate stored before this change always has a number, so it reads unchanged.
- The lines carry only relative links and ADR labels from the web, as before.
- A specification with no `Status:` line, or with no header room within 80 lines, is refused as a decision record is, and its reason stays open.

## Consequences

- The 5 specification reasons settle through the same freshness path as the decision record reasons. The count can fall to the number of records a person must settle.
- A decision record past the bound now gets its line. The check would already fail for such a record, so the line adds no new failure; the record still needs to be split.

## Verification

`document-reverse-headers.test.ts` covers the planner:

- A specification with `Status:` and `As of:` lines, amended by ADR-0008, lists one `amended` declaration. The output inserts `Amended by: [ADR-0008](../decisions/0008-rooms.md)` after `As of:`. After the write, the web lists no missing reverse header for it.
- A record already past the bound gets its line after `As of:`.
- A record within the bound whose line would push it past is still refused with `document_bound`.

`freshness-reverse-headers.test.ts` keeps covering the apply path, its commits, and the per-cycle limit for decision records.
