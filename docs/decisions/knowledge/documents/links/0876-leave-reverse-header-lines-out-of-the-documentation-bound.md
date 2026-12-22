# ADR-0876: Leave reverse header lines out of the documentation bound

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0631](0631-write-reverse-adr-header-lines-as-insert-only-freshness-edits.md) (a line that would push the record past the documentation bound is now written), [ADR-0805](0805-write-reverse-header-lines-into-amended-specifications.md) (the bound no longer applies to the lines)
Related: [ADR-0551](0551-measure-the-document-link-web-deterministically.md)

## Context

On 2026-12-22 the link web of the lervo repository listed 99 missing back-links in 34 documents (`apps/cli/test/repository-link-web-baseline.json`). The health line showed "99 amendments not linked back", and it had not fallen for days.

ADR-0631 refuses a reverse header line that would push a record past the documentation bound of 16,384 bytes or 240 lines, and keeps its reason open "until the record is split". Measured over these 99 on 2026-12-22, 59 lines would each push their record past the bound, so the planner refuses them. Another 4 are in records already past the bound, which ADR-0805 writes.

Decision records are written up to the bound. Each later amendment adds one link to the header of the record it amends, so a record that was within the bound when it was accepted crosses it only because other records amend it. Nobody splits a record for that reason, so the count of missing back-links could not reach zero. The bound counted lines that the authors did not write: each one restates a fact that the declaring record already holds in its `Amends:` or `Supersedes:` line.

## Decision

1. **The bound counts what the authors wrote.** `scripts/quality/lib/document-bound.mjs` owns the bounds and the measure that `scripts/quality/check-docs.mjs` applies. Within a document's header, on an `Amended by:` or `Superseded in part by:` line with or without a list marker, it leaves out only what the planner writes: a link of the form `[ADR-n](path)` and, after a link on a `Superseded in part by:` line, a part label of at most 120 characters in parentheses. A line that holds nothing else is left out whole, with the one blank line directly before it, because the planner writes that separator. Any other text on such a line counts, and so does every other header line, blank or not. The header starts after front matter of at most 64 lines and ends at the first section heading (`##` to `######`) or after 80 lines, the header-grammar limits. The same words in the body count.
2. **The planner no longer checks the bound.** A reverse header edit only inserts new lines, and inserts only what the measure leaves out; it never extends an existing line. `planReverseHeaderEdit` loses its `document_bound` refusal and its own copy of the bound, which duplicated the documentation check's number.
3. **Every other rule of ADR-0631 and ADR-0805 holds:** insert-only edits, the header-grammar self-check, `no_status_line`, the canonical roots, and at most 8 documents per cycle.

## States, privacy, and failure meaning

- No new event or state. The `ReverseHeaderPlan` skip reason `document_bound` is removed. No stored record carries a plan's skip reason, so nothing stored reads differently.
- A record whose authored bytes pass the bound still fails the documentation check, with the same message. Text that an author adds to a reverse header line can make it fail.
- The measure reads only the document's own bytes.

## Consequences

- The 59 refused lines can be planned. They reach the repository through the back-link step and its store proposals, at most 8 documents per cycle.
- This decision alone does not bring the count of missing back-links to zero. Of the 99 pairs in the baseline, 35 are never declared to the planner, so it writes no line for them. In 17 the declaring record is `proposed`, which ADR-0716 leaves out until it is accepted. In 13 the amended record names the ADR in its header without a link, and in 5 it names it elsewhere in the document. The planner accepts any naming, while the count requires a link. [ADR-0880](0880-count-a-missing-back-link-by-the-planners-own-answer.md) gives the count and the planner one definition.
- A record amended many times keeps a long list of links. The bound no longer limits that list, because it grows with the decision web, not with the record's own text.

## Verification

- `scripts/quality/test/document-bound.test.mjs` checks the measure: planner-written links and labels are left out, while authored text on a reverse line, a label over 120 characters, a plain ADR number, a reverse-looking line in the body or past the 80-line limit, and other blank header lines count. It also checks front matter, CRLF line ends, the exact bounds, the entrypoint bounds, and that `check-docs.mjs` uses only this measure. Each of twelve mutations of the measure or its caller fails at least one test.
- `packages/repository-knowledge/test/document-reverse-headers.test.ts` checks that a record a few bytes under the byte bound, and a record at 240 lines, each get their `Amended by:` line.
