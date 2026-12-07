# ADR-0751: Bound a freshness request by its token budget before the call

Status: `accepted`
Decision date: 2026-12-07
Amends: [ADR-0463](../0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md) (the bundle carries the whole document, and the budget is checked only after the call)
Related: [ADR-0721](0721-read-a-findings-evidence-pages-in-one-cycle.md), [ADR-0735](0735-retry-freshness-debt-only-for-a-finding-the-stage-still-observes.md)

## Context

A freshness generation call carries the stale document whole and up to 64 KiB of evidence. Nothing derived the request's size from `maximumTokensPerCandidate`, so the stage learned it was over the budget only from the usage the call reported. It then rejected the candidate with `freshness_budget_exhausted`, after the provider had been paid.

The repository's freshness state held nine such candidates, created from 2026-11-29 to 2026-12-03: three for `document-freshness.md`, two each for `code-convention.md` and ADR-0581, and one each for ADR-0615 and `ade-design-system.md`. Their observed totals ran from 30,148 to 42,841 tokens, 308,219 in all, and each became `budget_exceeded` debt. A retry built the same request and failed the same way.

The bundles of 31 Claude generation calls were still in CAS on 2026-12-07. Measured as the request the stage sends, the highest charge was 1.16 tokens per request byte. A structured answer takes more than one provider turn, and each turn is charged, so the ratio is above what a tokenizer would give. Codex calls were not observed.

## Decision

The stage estimates a generation request's tokens before the call, at 1.5 tokens per request byte. Request bytes are the instruction, the request JSON, and the response schema, which the call sends twice. The bound is `maximumTokensPerCandidate / 1.5` bytes: 20,000 at the default of 30,000 tokens.

1. **Document window.** A document over half the bound is carried as windows. The window is the first heading plus the heading section of each line the finding names (its suspicion lines and the lines of its missing references). When those sections are over half the bound, each is narrowed to its blank-line block, at most 12 lines on each side. Fenced code does not start a section. `document.sections[]` lists the carried one-based, inclusive line ranges, and each gap reads `[lines omitted]`. `document.hash` stays the whole document's, and hunks still anchor against the whole document. A document within half the bound, or one whose finding names no line, is carried whole.
2. **Evidence shares.** Every changed path gets an equal share of the evidence bytes left. A diff over its share becomes excerpts, and excerpts over their share keep their leading lines. Either case sets `evidenceTruncated`. Every changed path still gets an item, so coverage stays ready.
3. **Rebuild.** While the request is over the bound, the bundle is rebuilt under an evidence ceiling smaller by the overrun, at most three times.
4. **Pre-call rejection.** A request whose estimate is still over `maximumTokensPerCandidate` is never sent. The candidate is rejected with `freshness_budget_exhausted` and `rejectorKind: budget`, with `tokensObserved: 0`. It becomes debt and is not retried until its backoff passes, as before.

The provider no longer receives the bundle's `instructions` or `dependencyWitness`. The instruction already goes as the system prompt, and the witness is for Lervo's own checks. The bundle in CAS keeps both.

The observed-usage check stays: a call whose reported total is over the budget is rejected as before.

## States, privacy, and failure meaning

`FreshnessEvidenceBundleV1.document.sections[]` is additive and holds only line numbers. No event, state, or failure code is added. A pre-call rejection records no `resource.usage.recorded`, because no call was made.

## Consequences

- A `no_change_needed` verdict needs evidence that is not truncated. A document whose changed paths have more diff than the bound allows cannot settle as no change until changed-path paging lets a call see each path's whole diff. This is recorded as a follow-up.
- The 1.5 ratio is empirical and comes from Claude calls only. When observed usage on a bounded request goes over the budget, the ratio is wrong and the observed-usage rejection still catches it.
- The cross-check's own estimate (`bytes / 4`) is not changed here. No cross-check overrun has been observed.

## Verification

`freshness-request-bound.test.ts`: a document of more than 50 KB with a 15 KB diff produces a request within 20,000 bytes. The bundle carries line 3's section as its only window and excerpts in place of the diff, and the candidate is not rejected for budget. With `maximumTokensPerCandidate: 1000`, the candidate is rejected for budget with no generation call and `tokensObserved: 0`. Removing the pre-call guard, the rebuild, or the window each fails one of these tests. The window's section, block, and fence rules have their own cases in the same file.
