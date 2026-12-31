# ADR-0754: Page a freshness request by whole changed-path diffs

Status: `accepted`
Decision date: 2026-12-07
Amends: [ADR-0751](0751-bound-a-freshness-request-by-its-token-budget-before-the-call.md) (a request whose evidence the bound cut, on a finding with no unresolved reference, is deferred with `freshness_evidence_truncated`)
Amended by: [ADR-0780](0780-page-a-freshness-request-by-the-documents-sections.md) (when no split by changed path fits, the document's sections are split), [ADR-0790](0790-page-one-changed-paths-diff-by-its-hunks.md) (a path whose evidence fits no page alone is cut into pieces of its diff), [ADR-0791](0791-carry-answered-freshness-pages-across-days.md) (pages that cost more than a day are asked and reviewed over several days)
Amended by: [ADR-1119](answers/1119-give-a-repeated-document-question-the-change-and-the-reviewers-reason.md)
Related: [ADR-0463](../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md), [ADR-0587](../../../distribution/0587-abandon-a-background-provider-call-for-a-waiting-upgrade.md)

## Context

ADR-0751 bounds a generation request at `maximumTokensPerCandidate / 1.5` bytes. When the changed paths have more diff than that, it cuts the evidence, and for a finding with no unresolved reference it sends nothing: the only answer that finding admits is `no_change_needed`, and the assessment rejects that answer on cut evidence with `reference_unresolved`. The finding then stays out of admission until its document, its changes, or the policy changes. ADR-0751 records the cost in its own words: "Changed-path paging, which lets a call see each path's whole diff, brings both answers back. It is recorded as a follow-up."

## Decision

1. **When a request is paged.** The stage builds the bounded bundle as ADR-0751 does. When that bundle's evidence is cut and the finding has no unresolved reference, the stage takes the first build, made under the default evidence ceiling. If that build cut nothing, it is split into pages. Otherwise, and when any one path's whole evidence does not fit a page alone, or the split gives fewer than two pages, the bounded bundle is the only request and ADR-0751's deferrals apply unchanged.
2. **What a page carries.** Pages are filled in bundle path order, as many paths per page as fit the bound. Every page repeats the document window, the finding's reasons and references, the related documents, and any regeneration evidence. Each changed or deleted path is on exactly one page, with its evidence and its replacements' evidence. A renamed path's changed and deleted entries stay on one page. The page carries `page: { number, count }`, and is measured with the largest number it could carry, so numbering never pushes it over the bound. Its coverage is read over its own paths and evidence: `selectedCount` is the page's evidence count, and it is ready when every changed path on it has evidence and the directories every page repeats omit nothing. The instruction tells the provider that a page shows only some changed paths, and that an edit is justified only by what that page shows.
3. **Cost before the call.** A paged finding costs `pages × maximumTokensPerCandidate`. The estimate checked against one candidate's budget is the largest page's. A cost over `maximumTokensPerDay` is deferred with `freshness_request_over_budget`, as ADR-0751 defers a request that can never be sent. A cost over what today's budget has left for this finding is skipped without a call and without a recovery, counted in the cycle's `skippedForBudget`, and asked again in a later cycle. What a finding has left is the day's budget less the tokens used, less one candidate budget for each finding admitted after it.
4. **Calls.** The pages are asked in order, one call each, under one candidate budget each. The first page whose answer is not `no_change_needed`, is not generated, or used more than one candidate budget, becomes the candidate on its own: its bundle hash is the page's, and its evidence is the page's. Later pages are not asked.
5. **A no-change over every page.** When every page answers `no_change_needed`, one candidate is built on the whole bundle. Its policy budget is the candidate budget times the page count, it records `requestPages`, and its explanation joins the pages' explanations in page order while they fit 1,024 bytes, or keeps the first page's alone. Its `generationId` is derived from the whole bundle's hash and names no call; each page's call records its usage under its own generation identifier.
6. **Review.** The independent assessment of such a candidate rebuilds the same pages from the whole bundle and reviews each one. The review instruction tells it that the request is one named page, that the complete relevant evidence is what that page carries, and that it agrees when nothing on that page invalidates the document. Each review has one candidate budget, and the reviews have `maximumTokensPerCandidate × requestPages` in all. The first page with no verdict, a disagreement, or no reported usage ends the review. The stage starts the review only when today's tokens used plus that whole budget fit `maximumTokensPerDay`.
7. **Recovery key.** The evidence contract in the recovery key gains `lervo.document-freshness.request-pages.v1`, so a finding whose ADR-0751 recovery is exhausted is admitted once more.

## States, privacy, and failure meaning

- `FreshnessEvidenceBundleV1.page` is additive and holds two integers. A bundle without it is a whole request.
- `DocumentFreshnessCandidateV1.requestPages` is additive and holds one integer, at least 2. Absent means one request, and readers that do not know it read a candidate of one request. It means the answer and its review were asked over that many requests and its budget is that many candidate budgets.
- A skip for today's budget records no recovery, no candidate, and no `resource.usage.recorded`, because no call was made. It adds one to `skippedForBudget` in `document.freshness.cycle.completed`; no event or field is added.
- Each page asked is stored in CAS like the bundle and holds a subset of the bundle's paths and evidence text, nothing more.
- A page that defers its call (an unavailable provider, an abandoned call) defers the finding as one call would. Pages asked before it are charged as observed, and an abandoned call at its bound, as ADR-0587 charges it.

## Consequences

- A finding whose diff is over the bound, whose paths each fit a page, and that has no unresolved reference, can now settle `no_change_needed` or be edited from the page that shows the change. A path whose whole evidence alone is over a page is still deferred with `freshness_evidence_truncated`.
- A paged finding costs up to `pages` candidate budgets to generate and as many to review. A day budget below that cost never sends it.
- An edit proposed from one page has seen only that page's paths. Its cross-check reads the same page, so it checks the edit against the evidence the edit cites.
- The recovery key change reopens every exhausted ADR-0751 recovery once, including those no page can help; they exhaust again after two cycles. This reopening is not tested.

## Verification

`freshness-request-bound.test.ts` covers a finding with four changed paths of 150 lines each, whose diffs are together over the bound:

- With every page answering `no_change_needed`, four calls are made, one per page, with page numbers 1 to 4 and each path on exactly one page. The candidate is `verified` on the whole, uncut bundle with `requestPages: 4`, its four reviews ran over the same pages, and its observed tokens, eight calls of 9,300, are over one candidate budget of 30,000 and within four.
- A day budget of 100,000 defers the finding with `freshness_request_over_budget` and makes no call.
- With 40,000 of the day's 150,000 tokens used, the four pages' 120,000 do not fit: the finding is skipped with `skippedForBudget: 1`, no call, and no recovery. With the day reset, the next cycle asks all four pages.
- Every generation and review call reads a `selectedCount` equal to its page's evidence count, fewer than the four paths, and every review's system instruction names the page.
- An `edit` on page 1 makes one call and builds the candidate on page 1 alone, with its path and its evidence count.
- A page call that reports 31,300 tokens ends the calls at page 1.

A unit case splits three large paths and one renamed path with a replacement into three pages: the renamed path's changed and deleted entries and the evidence of its new path, old path, and replacement are on one page and on no other, each page's coverage counts its own evidence, and only a page's review instruction carries the page sentence. Unit cases also cover the explanation join and the review gate (30,000 tokens used with four pages in a 150,000 day is due; 30,001 is not).

Each of these mutations fails a test: never paging, not multiplying the admission cost, removing the skip, not multiplying the candidate budget, not multiplying the review budget, not multiplying the review gate, not stopping at a non-no-change page, not stopping at a page over budget, dropping `page`, dropping `requestPages`, copying the whole bundle's coverage onto a page, keying a renamed path's deleted entry apart from its changed entry, dropping a deleted path's replacements from its page, leaving the page sentence out of a page's review instruction, and adding it to a whole request's.
