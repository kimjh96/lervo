# ADR-0780: Page a freshness request by the document's sections

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0751](0751-bound-a-freshness-request-by-its-token-budget-before-the-call.md) (a request the document keeps over the bound is deferred with `freshness_request_over_budget`), [ADR-0754](0754-page-a-freshness-request-by-whole-changed-path-diffs.md) (only changed paths are split)
Amended by: [ADR-0790](0790-page-one-changed-paths-diff-by-its-hunks.md) (parts that cannot carry every path are joined within the document's share, and a path over a page beside them goes in pieces of its diff), [ADR-0791](0791-carry-answered-freshness-pages-across-days.md) (section pages that cost more than a day are asked over several days), [ADR-1134](answers/1134-ask-about-a-large-folder-by-the-list-of-its-changes.md) (smaller parts when half a request leaves no room), [ADR-1164](answers/1164-begin-only-a-document-question-that-its-turns-can-finish.md) (a question that needs more requests than its turns pay is not begun)
Related: [ADR-0463](../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md)

## Context

ADR-0751 gives the document at most half of a request and windows it at the lines a finding names. A finding that names no line, such as a suspicion on a changed path the document never mentions, gets the whole document. A window of named lines can also be over half the request when the named sections are long. ADR-0754 splits only the changed paths, and every page repeats the document window, so no page of paths fits either. Such a finding was deferred with `freshness_request_over_budget` in every cycle and never judged, however small its evidence.

## Decision

1. **When a request is paged.** The stage builds the bounded bundle as ADR-0751 does. When its evidence is cut and the finding has no unresolved reference, as ADR-0754 states, or when the bounded request is still estimated over `maximumTokensPerCandidate`, the stage takes the first build, made under the default evidence ceiling. If that build cut nothing, it is split into pages: by changed path as ADR-0754 does when that fits, otherwise by the document's sections. Otherwise the bounded bundle is the only request and ADR-0751's deferrals apply unchanged.
2. **Parts.** The document window the bundle carries is read back to its one-based document lines, from its text and its `sections`. The first heading outside a fenced block is its title. The other lines are cut into sections at every heading outside a fenced block and wherever the window omits lines. A section over half the request bound is cut at blank lines into paragraphs, and a paragraph over it at line ends; those pieces are joined back in order while they fit half the bound. Each piece is a part. Every carried line other than the title is in exactly one part.
3. **Pages.** Consecutive parts share a page while the page, carrying every path, fits the bound. A part that cannot carry every path goes alone with groups of paths, filled in bundle path order as ADR-0754 fills them; each group is one page. A page's document is a window like ADR-0751's: the title and the page's lines at their document line numbers, `[lines omitted]` where document lines are left out, and `sections` naming the carried ranges, so a hunk on any page anchors against the whole document. Pages are numbered and measured as ADR-0754 measures them. When one part with one path is over the bound, the window has one part, or the split gives fewer than two pages, the request is not paged.
4. **Unresolved references.** A bundle with an unresolved reference is never split by sections. `references_resolve` passes an edit only when no reference is left in the whole document, and the generation instruction refuses a no-change while a reference is listed. A page that does not carry every referenced line could do neither: an edit from it fails the check, and filtering the references to the page's lines would let a page without them propose the candidate. Such a request is paged by changed path, whose pages carry the whole window and every reference, or deferred as before.
5. **Calls, cost, and review.** Pages of sections follow ADR-0754 items 3 to 6 unchanged: one candidate budget per page before the first call, pages asked in order, the first page that is not `no_change_needed` becoming the candidate on its own, a no-change over every page built on the whole bundle with `requestPages`, and the review rebuilding the same pages. The generation and review instructions say that a page carries some changed paths or some sections of the document, and that a no-change means nothing on the page invalidates the document text the page carries.
6. **Recovery key.** The recovery key gains `lervo.document-freshness.document-pages.v1`, so a finding whose ADR-0751 recovery is exhausted is admitted once more.

## States, privacy, and failure meaning

- No event, state, or field is added. A page of sections uses `page` and `document.sections`, which ADR-0754 and ADR-0751 define. A candidate answered over pages of sections records `requestPages` as ADR-0754 does.
- Each page asked is stored in CAS like the bundle and holds a subset of the document's lines and the bundle's evidence text, nothing more.
- A window whose text does not match its sections is not paged, and the request is deferred as before.

## Consequences

- A finding on a document of any size is judged when each path's whole evidence fits beside one part and today's budget holds one candidate budget per page. The integration case settles a 44,207-byte document whose finding names no line.
- A document of `N` request halves costs about `N` candidate budgets to generate and as many to review. A finding whose page count costs more than `maximumTokensPerDay` is asked over several days ([ADR-0791](0791-carry-answered-freshness-pages-across-days.md)).
- One changed path whose whole diff is over a request with no document line beside it is still deferred with `freshness_request_over_budget`. Splitting one path's diff by hunk is a follow-up.
- A finding with an unresolved reference whose window is over half a request is still deferred with `freshness_request_over_budget`, as before this decision.
- An edit proposed from a page of sections has seen only those sections. Its cross-check reads the same page, and the generation instruction already keeps each hunk's `before` inside one carried range.
- The recovery key change reopens every exhausted recovery once, including those no page can help; they exhaust again after two cycles. This reopening is not tested.

## Verification

`freshness-document-pages.test.ts` covers the parts and the pages:

- A whole document is cut after its title into heading sections within the bound, each line in one part, in order. A section over the bound is cut between paragraphs, and a paragraph over it between lines.
- A window of three named lines in a 30-section document reads back to its document lines, a page window of its second part repeats the title, marks the omitted lines before and after, and reads back to that part. A window whose text does not match its sections is refused.
- At the real 20,000-byte bound, a 27 KiB document with two small paths splits into pages that each fit, repeat the title, carry both paths and the bundle's coverage, and together carry every line once. With two paths whose evidence fits beside a part only one at a time, every page carries one path, and each path goes with every line once. A 9,000-byte paragraph beside a path whose evidence alone makes a 17,365-byte request is not paged; the same document with a small path is. The same 27 KiB document with unresolved references in sections 2 and 140 is not paged by sections; without them it is.
- A finding on a 44,207-byte document whose suspicion names no line is asked over pages of its sections, each carrying the changed path, together every line. It settles `verified` `no_change_needed` on the whole, unwindowed bundle with `requestPages` equal to the call count, with no recovery, and its reviews read the same sections and are told a page carries some sections. An `edit` on page 1 makes one call and builds the candidate on page 1, whose window carries the replaced line at its own line number.

`freshness-request-bound.test.ts` keeps a finding whose one changed path is over a request alone deferred with `freshness_request_over_budget` and no call.

Each of these mutations fails a test: paging a bundle with unresolved references by sections fails one case, never paging by sections fails four cases, and paging only for cut evidence, without the over-the-bound condition, fails five cases in `freshness-request-bound.test.ts`.
