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

1. **The bound counts what the authors wrote.** `scripts/quality/lib/document-bound.mjs` owns the measure that `scripts/quality/check-docs.mjs` applies. Within a document's header, it does not count `Amended by:` or `Superseded in part by:` lines, with or without a list marker. It does not count blank lines there either. The header ends at the first section heading (`##` to `######`) or after 80 lines, the header-grammar limit. All other bytes and lines count as before, including the same words in the body.
2. **The planner no longer checks the bound.** A reverse header edit inserts only lines the measure leaves out, plus at most one blank separator line in the header. So it can never push a document past the bound. `planReverseHeaderEdit` loses its `document_bound` refusal and its own copy of the bound, which duplicated the documentation check's number.
3. **Every other rule of ADR-0631 and ADR-0805 holds:** insert-only edits, the header-grammar self-check, `no_status_line`, the canonical roots, and at most 8 documents per cycle.

## States, privacy, and failure meaning

- No new event or state. The `ReverseHeaderPlan` skip reason `document_bound` is removed. No stored record carries a plan's skip reason, so nothing stored reads differently.
- A record whose authored bytes pass the bound still fails the documentation check, with the same message. The measure only stops counting the reverse lines and the header blank lines.
- The measure reads only the document's own bytes.

## Consequences

- The 59 refused lines can be planned. They reach the repository through the back-link step and its store proposals, at most 8 documents per cycle. The count of missing back-links can fall to the lines that a person must settle: those with no `Status:` line or no header room.
- A record amended many times keeps a long `Amended by:` line. The bound no longer limits that line, because it grows with the decision web, not with the record's own text.

## Verification

- `scripts/quality/test/document-bound.test.mjs` checks four cases. A record's authored lines all count. Plain and list reverse lines, with a blank separator, measure the same as the record without them. A reverse-looking line in the body counts. CRLF line ends count as written. Each of four mutations of the measure fails at least one of these tests: counting reverse lines, counting header blank lines, reading past the first section heading, and assuming one-byte line ends.
- `packages/repository-knowledge/test/document-reverse-headers.test.ts` checks that a record a few bytes under the byte bound, and a record at 240 lines, each get their `Amended by:` line.
