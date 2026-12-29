# ADR-0756: Estimate a freshness review call by its measured cost

Status: `accepted`
Decision date: 2026-12-07
Amends: [ADR-0557](0557-cross-check-freshness-candidates-in-an-independent-no-capability-session.md) (a cross-check round is estimated at four bytes per token), [ADR-0751](0751-bound-a-freshness-request-by-its-token-budget-before-the-call.md) (the measured ratio behind its bound)
Amended by: [ADR-0766](0766-give-a-freshness-candidates-second-cross-check-round-its-own-budget.md) (a second cross-check round brings its own candidate budget), [ADR-1109](../../repository/canonicalization/patterns/1109-bound-a-practice-call-by-its-evidence-and-reserve-its-tokens.md) (practice calls use the estimate)
Related: [ADR-0604](../../semantics/0604-share-one-review-contract-per-candidate-and-cache-only-accepted-answers.md), [ADR-0754](0754-page-a-freshness-request-by-whole-changed-path-diffs.md)

## Context

Before a cross-check round, the stage estimates its tokens as the stored input's bytes, the instruction, and the schema, divided by four. A round estimated over what is left of the candidate budget settles as `unavailable` without a call. The independent assessment charges the same estimate for a call whose usage the provider did not report. Four bytes per token is a tokenizer's ratio. A provider call costs more than its request's tokens, so the estimate let rounds through that the candidate could not pay for.

On 2026-12-07 the repository's event store held 67 `resource.usage.recorded` records for freshness calls, from 2026-11-28 to 2026-12-06. All were Claude, and all were observed. 44 matched, by their `turnEventId`, a generation call whose bundle was still in CAS. Their requests, counted as `freshnessGenerationRequestBytes` counts them, ran from 11,207 to 70,258 bytes, and their totals from 6,581 to 30,584 tokens:

- Each call was charged 0.358 to 0.610 tokens per request byte. Four bytes per token underestimated every call, by 1.43 to 2.44 times.
- A straight line fits the charge as 3,718 tokens plus 0.3716 per request byte, with residuals from −4,610 to +3,663 tokens. The fixed part is what any call costs: it starts a provider session, and its own prompt and turns are charged with the request. A small request is therefore underestimated most.
- At the same slope, a fixed part of 7,381 tokens puts every call at or under the line.

The other 23 records matched no generation identifier. Each came minutes after a generation call, so they are most likely the candidates' independent assessments. Their identifiers could not be recomputed, so their request bytes were not measured.

No cross-check call has a usage record. The 37 candidates in the repository's freshness state have `crossCheck: not_required` (32) or `unavailable` (5), and none records a round. Codex calls were not observed.

ADR-0751 reports 1.16 tokens per request byte as the most one generation call was charged, and explains it by a structured answer taking more than one charged turn. One call was charged at most 0.610. A candidate's `tokensObserved` sums every call it made: its generation call, then the independent assessment for a no-change finding, or its cross-check rounds for an edit or archive. The two never meet on one candidate: an assessment runs only on a `no_change_needed` candidate, whose cross-check is `not_required`. Divided by its generation request's bytes, `tokensObserved` is at most 1.131 over the candidates still in the freshness state, none of which records a cross-check round. The 1.16 figure could not be reproduced.

## Decision

A freshness review call is estimated at **7,500 tokens plus 0.375 tokens per request byte**: the covering fixed part and the fitted slope, each rounded up. Request bytes are counted as the call sends them: the system prompt, the JSON request, and the response schema, which the call sends twice.

1. **Cross-check.** A round is estimated over the contract view it sends, with the cross-check instruction and schema, not over the stored input's bytes. A round estimated over the remaining candidate budget still settles as `unavailable` with `freshness_budget_exhausted`, and no call is made.
2. **Independent assessment.** A call whose usage is unknown is charged this estimate of the page it sent. The estimate no longer counts the bundle's `instructions` or `dependencyWitness`, which the provider does not receive.

The generation bound of ADR-0751 stays at 1.5 tokens per request byte. The candidate budget pays for the generation call and then either the assessment of a no-change finding or the cross-check rounds of an edit or archive: one round, or two for `safety_or_policy` hunks, user-owned `statement` hunks, and archives (ADR-0561). 1.5 per byte is above what generation and assessment cost on every candidate still in the freshness state; no cross-check round was measured against it. Its explanation is corrected here; its value is not changed.

## States, privacy, and failure meaning

No state, event, or field is added. `freshness_budget_exhausted` keeps its meaning: before a call, the estimate did not fit what was left; after it, the observed total went over the budget.

## Consequences

- A cross-check round needs more than 7,500 tokens left in the candidate budget. An edit or archive whose generation and earlier rounds spent more than 22,500 of the default 30,000 tokens settles its next round as `unavailable` before the call, where `bytes / 4` would have sent it and then rejected the candidate on its observed usage.
- A two-round candidate can spend its generation and first round and still end `unavailable`. At the bound, a 20,000-byte generation request costs about 11,150 tokens on the fitted line, and a first round over a 24 KiB excerpt about 13,750; the 5,100 tokens left cannot pay a second round. Whether the generation bound should leave room for two rounds is a follow-up.
- A provider that reports no usage spends a candidate's budget in fewer assessments. The pause after three answers without usage (ADR-0604) is unchanged.
- The estimate rests on Claude generation calls of at least 11,207 request bytes. Cross-check requests carry hunks rather than whole bundles and may be smaller; their size was not measured. The fixed part keeps a small request's estimate above a tokenizer's.
- A cross-check round may go to Codex, whose cost was not observed. The observed-usage check still rejects a call that went over the budget.
- When cross-check calls record usage, their tokens per request byte are measured against this line. That measurement is a follow-up.

## Verification

`freshness-call-estimate.test.ts` holds the 44 measured calls. The estimate covers each of them, and `bytes / 4` underestimates each. In `document-freshness-cross-check.test.ts`, a generation charged 22,300 tokens leaves 7,700, which `bytes / 4` would have spent on a round. The round settles as `unavailable` with `freshness_budget_exhausted`, the provider receives no cross-check call, and only the generation records usage. In `document-freshness-fixtures.test.ts`, an assessment without usage is charged more than 7,500 tokens. In the same file, a Lervo-managed safety edit is charged 11,150 tokens for generation and 13,750 for its first round. Its second round settles as `unavailable` with `freshness_budget_exhausted` and no call, and `tokensObserved` is the two calls' sum, with no assessment. With the estimate set back to `bytes / 4`, all three tests fail.
