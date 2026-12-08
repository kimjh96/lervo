# ADR-0790: Page one changed path's diff by its hunks

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0754](0754-page-a-freshness-request-by-whole-changed-path-diffs.md) (a path whose whole evidence alone is over a page is not paged), [ADR-0780](0780-page-a-freshness-request-by-the-documents-sections.md) (a part that cannot carry every path goes alone with its paths)
Related: [ADR-0751](0751-bound-a-freshness-request-by-its-token-budget-before-the-call.md), [ADR-0463](../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md)

## Context

ADR-0754 pages a request by whole changed paths, and ADR-0780 pages it by the document's sections when no split by path fits. Both keep each path's diff whole on one page. A path whose diff is over a request with no other evidence beside it therefore fits no page. Such a finding was deferred with `freshness_request_over_budget` in every cycle and never judged. When the document window was also on every page, a diff within the 16 KiB per-path bound but over a page beside the window was cut to excerpts, and the finding was deferred with `freshness_evidence_truncated`.

ADR-0780 also gave each part that cannot carry every path its own pages. A long document then cost at least one page per section for each path group. In the integration case, 401 sections with a diff in two pieces made 802 pages, far over a day's budget.

## Decision

1. **Pieces of a diff.** When a path's evidence fits no page alone, and the path has one changed entry with a diff, the diff is cut into pieces. Hunks are joined in diff order while the piece fits a page beside the page's other content. A hunk that does not fit alone is cut between rows. A row is one context line, or the k-th removed and the k-th added line of one change, so a removal stays beside its addition. A `\ No newline at end of file` marker stays with the line before it. Each piece repeats the file header and recomputes each hunk header for the rows it carries; a side that covers no line is written at the line before it, as git writes it. Applied in order, the pieces make the same new text as the whole diff.
2. **Pages of pieces.** Each piece is on its own page, with the path's deleted entries and evidence. The page's changed entry carries the piece as `diff` and `diffPart: { number, count }`. Pages of pieces are numbered, measured, asked, and reviewed as ADR-0754 items 3 to 6 state. The stored bundle, the candidate, and its `bundleHash` keep the whole diff without `diffPart`.
3. **When no piece fits.** A path is not paged, and the request is deferred as before, when its diff is null (binary, or replaced by excerpts), when it has more than one changed entry, when the diff has no hunk, or when one row does not fit a page alone.
4. **Joining parts.** In a split by sections, consecutive parts that cannot carry every path are joined while their window stays within the document's share of a request (ADR-0751) and no path that fit beside the joined parts whole would have to be cut. The joined parts then go with their paths over pages, as ADR-0780 item 3 states.
5. **Instructions.** The generation and review instructions say that a page may carry one part of one changed path's diff, named by its `diffPart`.
6. **Recovery key.** The recovery key gains `lervo.document-freshness.diff-pieces.v1`, so a finding whose recovery is exhausted is admitted once more.

## States, privacy, and failure meaning

- `changedPaths[].diffPart` is additive and present only on a page that carries one piece of a diff. Absent, the entry's `diff` is whole. No event or state is added.
- A piece holds only lines of the path's diff, which the whole bundle already carries.
- A piece that does not fit, or a diff that cannot be read, leaves the request unpaged, and the finding is deferred with the reason it had before this decision.

## Consequences

- A finding whose one changed path has a diff over a request is judged when one row fits beside the document window and today's budget holds one candidate budget per page.
- A finding with a long document and a large diff makes far fewer pages: the integration case makes 37 pages over 8 groups of sections, where it made 802.
- An edit proposed from a page with one piece has seen only that piece. Its cross-check reads the same page.

## Limits

- A diff over the 16 KiB per-path bound is replaced by excerpts when the bundle is built, so no whole diff is left to cut. Such a finding is still deferred with `freshness_evidence_truncated`. Keeping a larger whole diff for paging changes the evidence bound and is a follow-up.
- Pages that together cost more than `maximumTokensPerDay` are still deferred with `freshness_request_over_budget`. Carrying answered pages across days is a follow-up.
- A binary diff and a path with several changed entries are not cut.

## Verification

`freshness-diff-pieces.test.ts` covers the pieces:

- A diff of three hunks that fits whole is one piece. With room for two hunks, it is two pieces of two hunks and one hunk.
- One hunk of 180 changed lines cut at 1,200 bytes gives four or more pieces within the bound, each removal beside its addition.
- A change of four removed lines and one added line, and a last line with a no-newline marker, is cut so the marker never starts a piece.
- A pure addition `@@ -0,0 +1,4 @@` cut in two gives `@@ -0,0 +1,2 @@` and `@@ -0,0 +3,2 @@`.
- In every case the pieces, applied in order with each hunk checked against its old lines, make the new text.
- A binary diff, text that is not a diff, and a row that does not fit alone give null.

`freshness-request-bound.test.ts` covers the stage:

- A finding on a 73,807-byte document with one 330-line changed path whose suspicion names no line is asked over fewer than 50 pages of joined sections, each section group with every piece of the diff. Every page carries one piece with its `diffPart`, and together the pieces carry every changed line once. It settles `verified` `no_change_needed` on the whole bundle, with no recovery, and its reviews read the same pieces and are told a page may carry a part of a diff.
- A finding whose document window names the path, with a 15 KiB diff, is asked over pages that each repeat the window and carry one piece in order. It settles `verified` with an uncut bundle.
- A diff over 16 KiB is still replaced by excerpts and deferred as cut evidence.

`freshness-document-pages.test.ts` checks that sections which cannot carry both of two paths share pages, each page with more than one section, while each path stays whole.

Each of these mutations fails a test: never cutting a path into pieces fails two cases; never joining parts fails two; dropping the earlier rows from a cut hunk's old start fails two; writing a side that covers no line at its first line fails one; and never cutting a hunk between rows fails two.
