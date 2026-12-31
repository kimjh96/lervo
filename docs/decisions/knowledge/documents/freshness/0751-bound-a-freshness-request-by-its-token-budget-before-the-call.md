# ADR-0751: Bound a freshness request by its token budget before the call

Status: `accepted`
Decision date: 2026-12-07
Amends: [ADR-0463](../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md) (the bundle carries the whole document, and the budget is checked only after the call)
Amended by: [ADR-0756](0756-estimate-a-freshness-review-call-by-its-measured-cost.md) (one call was charged at most 0.610 tokens per request byte; 1.16 could not be reproduced), [ADR-0780](0780-page-a-freshness-request-by-the-documents-sections.md) (a request the document keeps over the bound is split by the document's sections), [ADR-1134](answers/1134-ask-about-a-large-folder-by-the-list-of-its-changes.md) (after a question that is too large, the cycle first asks the smaller one)
Amended by: [ADR-1119](answers/1119-give-a-repeated-document-question-the-change-and-the-reviewers-reason.md)
Related: [ADR-0721](0721-read-a-findings-evidence-pages-in-one-cycle.md), [ADR-0735](0735-retry-freshness-debt-only-for-a-finding-the-stage-still-observes.md)

## Context

A freshness generation call carries the stale document whole and up to 64 KiB of evidence. Nothing derived the request's size from `maximumTokensPerCandidate`, so the stage learned it was over the budget only from the usage the call reported. It then rejected the candidate with `freshness_budget_exhausted`, after the provider had been paid.

The repository's freshness state held nine such candidates, created from 2026-11-29 to 2026-12-03: three for `document-freshness.md`, two each for `code-convention.md` and ADR-0581, and one each for ADR-0615 and `ade-design-system.md`. Their observed totals ran from 30,148 to 42,841 tokens, 308,219 in all, and each became `budget_exceeded` debt. A retry built the same request and failed the same way.

The bundles of 31 Claude generation calls were still in CAS on 2026-12-07. Measured as the request the stage sends, the highest charge was 1.16 tokens per request byte. A structured answer takes more than one provider turn, and each turn is charged, so the ratio is above what a tokenizer would give. Codex calls were not observed.

The twelve budget-rejected candidates whose bundles were in CAS on 2026-12-07 were all `no_change_needed` answers to findings whose only reason was `connected_path_changed`. None had a suspicion line or a missing reference, so a window built only from those lines would have been empty, and the documents (31 KB to 56 KB) would still have been carried whole. A `no_change_needed` answer also needs evidence that was not cut: the assessment rejects it with `reference_unresolved` when `evidenceTruncated` is set. A call made on cut evidence for such a finding pays for an answer the stage cannot admit.

## Decision

The stage estimates a generation request's tokens before the call, at 1.5 tokens per request byte. Request bytes are the instruction, the request JSON, and the response schema, which the call sends twice. The bound is `maximumTokensPerCandidate / 1.5` bytes: 20,000 at the default of 30,000 tokens.

1. **Document window.** A document over half the bound is carried as windows. The window is the first heading plus the heading section of each line the finding names. A finding names its suspicion lines, the lines of its missing references, the lines of references whose target is a changed connected path or one of its directories, and the lines that write a changed path, or one of its directories of two or more segments, as a whole path. A directory written inside a longer path, such as `vendor/packages/host/src` for `packages/host/src`, does not count. When those sections are over half the bound, each is narrowed to its blank-line block, at most 12 lines on each side. Fenced code does not start a section. `document.sections[]` lists the carried one-based, inclusive line ranges, and each gap reads `[lines omitted]`. `document.hash` stays the whole document's, and hunks still anchor against the whole document. A document within half the bound, or one whose finding names no line, is carried whole.
2. **Evidence shares.** Every changed path gets an equal share of the evidence bytes left. A diff over its share becomes excerpts, and excerpts over their share keep their leading lines. Either case sets `evidenceTruncated`. Every changed path still gets an item, so coverage stays ready.
3. **Rebuild.** While the request is over the bound, the bundle is rebuilt under an evidence ceiling smaller by the overrun, at most three times.
4. **Pre-call deferral.** Two requests are never sent, and no candidate is created for them:
   - A request whose estimate is still over `maximumTokensPerCandidate` is deferred with `freshness_request_over_budget`.
   - A request whose evidence was cut while the finding has no unresolved reference is deferred with `freshness_evidence_truncated`. Its only admissible answer is `no_change_needed`, which cut evidence cannot support. A finding with an unresolved reference is still sent with cut evidence, because its answer must be an edit.

   Both are evidence recoveries of that one finding, like `freshness_evidence_incomplete`, and the cycle goes on to the next finding. The second attempt exhausts the recovery, since no cursor can page this evidence, and the finding then stays out of admission while its recovery key holds. The key covers the document hash, the connected path changes, the references, the policy, and the evidence contract, so a changed document, a new change, or a larger `maximumTokensPerCandidate` brings the finding back. The recovery keeps its reason after it is exhausted, so `lervo knowledge freshness status` still says why.

The provider no longer receives the bundle's `instructions` or `dependencyWitness`. The instruction already goes as the system prompt, and the witness is for Lervo's own checks. The bundle in CAS keeps both.

The observed-usage check stays: a call whose reported total is over the budget is rejected as before.

## States, privacy, and failure meaning

`FreshnessEvidenceBundleV1.document.sections[]` is additive and holds only line numbers. `freshness_request_over_budget` and `freshness_evidence_truncated` are added as technical recovery reasons in `evidenceRecovery[].reason` and in the status's `technicalRecovery.reasonCounts`. They hold no path or text and request no owner approval. The `document.freshness.evidence.recovered` event is unchanged: a deferral records `incomplete` and an exhausted one `exhausted`. A deferral records no `resource.usage.recorded`, because no call was made.

## Consequences

- A finding whose changed paths have more diff than the bound allows, and that has no unresolved reference, is never sent. The stage could have proposed an edit from the cut evidence; it no longer can. Changed-path paging, which lets a call see each path's whole diff, brings both answers back. It is recorded as a follow-up, decided in [ADR-0754](0754-page-a-freshness-request-by-whole-changed-path-diffs.md).
- A large document that names neither a changed path nor one of its directories is carried whole and deferred with `freshness_request_over_budget`. On 2026-12-07 this held for `ade-design-system.md`, whose changed paths are under `apps/ade/` and which writes neither.
- The 1.5 ratio is empirical and comes from Claude calls only. When observed usage on a bounded request goes over the budget, the ratio is wrong and the observed-usage rejection still catches it.
- The cross-check's own estimate (`bytes / 4`) is not changed here. No cross-check overrun has been observed.

## Verification

`freshness-request-bound.test.ts` covers a `connected_path_changed` finding on a document of more than 50 KB:

- When the document names no line, no generation call is made, no candidate is created, and after two cycles the recovery is exhausted with `freshness_request_over_budget`.
- When line 3 writes the changed path and its diff is 15 KB, the bundle carries line 3's section as its only window and excerpts in place of the diff, within 20,000 request bytes. No call is made, and the recovery reads `freshness_evidence_truncated`.
- When the diff is small, one call is made with the whole diff, and the `no_change_needed` candidate is not rejected. The provider receives neither `instructions` nor `dependencyWitness`.
- With four changed paths, a 60 KiB first file, and a deleted path whose 40 KiB same-basename replacement is found, the later paths keep their whole diffs.

Each of these mutations fails a test: giving a path all the free bytes, giving a replacement all the free bytes, removing either deferral, removing the path lines, accepting a directory inside a longer path, replacing the exhausted reason, and sending the witness. The named lines and the window's section, block, and fence rules have their own cases in the same file.
