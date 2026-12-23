# ADR-0914: Charge an unanswered cross-check to the day, not to its retry

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0766](0766-give-a-freshness-candidates-second-cross-check-round-its-own-budget.md) (a failed call counts against its round's bound)
Related: [ADR-0557](0557-cross-check-freshness-candidates-in-an-independent-no-capability-session.md), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0735](0735-retry-freshness-debt-only-for-a-finding-the-stage-still-observes.md)

## Context

A cross-check call that reaches the provider and fails reports no usage, so it is charged its whole bound: everything left of the round's budget. That charge keeps the daily budget honest. The same number was also added to what the candidate had spent, and the retry was bounded by what was left. Nothing was left, so every retry of a failed call settled `freshness_budget_exhausted` without a call and rejected the candidate. The retry that the candidate contract promises could never run.

## Decision

1. **An unanswered call takes nothing from its retry.** What a call that settled `unavailable` was charged is also summed on the candidate as `crossCheckUnansweredTokens`. A round's bound is one candidate budget for each round asked so far (ADR-0766) plus that sum, so a retry has the bound its first call had. Answered calls and the generation count as before, and a call over its own bound still rejects the candidate.
2. **The day still pays for every call.** The charge to the daily budget and to `tokensObserved` is unchanged, and a retry whose bound today cannot pay stays `pending`.
3. **A charged call waits longer each time.** The first retry waits one hour and each later one doubles the wait. A call that was charged nothing still waits at most one day. A charged call keeps doubling to the sixteen-day bound that Lervo debt uses, because the candidate budget no longer ends its retries.

`packages/repository-knowledge-runtime/src/freshness-cross-check.ts` bounds and charges each call, `packages/repository-knowledge/src/document-freshness-cross-check.ts` adds an unanswered charge to the candidate's sum, `packages/repository-knowledge/src/document-freshness-debt.ts` sets the wait, and `packages/repository-knowledge/src/document-freshness-contract.ts` holds the field.

## States, privacy, and failure meaning

`DocumentFreshnessCandidateV1.crossCheckUnansweredTokens` is additive and holds a token count only. Absent, no unanswered call was charged. No event, state, or reason is added.

## Consequences

- A candidate whose provider call failed is checked again and applied, instead of being rejected and generated again at the cost of another generation call.
- A call that always fails can be charged about 28,500 tokens at 0, 1, 3, 7, and 15 hours, which is most of one default 150,000-token day. After that it is asked after 31, 63, and 127 hours, and so on. The daily budget bounds the first day.
- A candidate that failed before this change has no sum. Its next retry is rejected as before, and its finding regenerates or becomes Lervo debt.

## Verification

`packages/repository-knowledge-runtime/test/document-freshness-cross-check.test.ts` runs a cycle whose cross-check provider fails, then a cycle 61 minutes later: the same candidate is asked again and applied, and the day is charged every call. `packages/repository-knowledge/test/document-freshness-cross-check.test.ts` holds the sum over several failures and the waits of 1, 16, 32, 256, and 384 hours.
