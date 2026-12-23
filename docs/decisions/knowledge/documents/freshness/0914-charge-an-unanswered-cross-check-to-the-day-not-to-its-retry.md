# ADR-0914: Charge an unanswered cross-check to the day, not to its retry

Status: `accepted`
Decision date: 2026-12-23
Amends: [ADR-0766](0766-give-a-freshness-candidates-second-cross-check-round-its-own-budget.md) (a failed call counts against its round's bound)
Related: [ADR-0557](0557-cross-check-freshness-candidates-in-an-independent-no-capability-session.md), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0735](0735-retry-freshness-debt-only-for-a-finding-the-stage-still-observes.md)

## Context

A cross-check call that reaches the provider and fails reports no usage, so it is charged its whole bound: everything left of the round's budget. That charge keeps the daily budget honest. The same number was also added to what the candidate had spent, and the retry was bounded by what was left. Nothing was left, so every retry of a failed call settled `freshness_budget_exhausted` without a call and rejected the candidate. The retry that the candidate contract promises could never run.

## Decision

1. **An unanswered call takes nothing from its retry.** What a call that settled `unavailable` was charged is also summed on the candidate as `crossCheckUnansweredTokens`. A round's bound is one candidate budget for each round asked so far (ADR-0766) plus that sum, so a retry has the bound its first call had. Answered calls and the generation count as before, and a call over its own bound still rejects the candidate.
2. **The day still pays for every call.** The charge to the daily budget and to `tokensObserved` is unchanged. A retry is armed only when it is due and what is left of the day can pay its bound. Until then the candidate keeps its held state and its reason.
3. **A charged call waits longer each time.** The first retry waits one hour and each later one doubles the wait. A call that was charged nothing still waits at most one day. A charged call keeps doubling to the sixteen-day bound that Lervo debt uses, because the candidate budget no longer ends its retries.
4. **A check that waits is shown with its next time.** Every surface that lists held candidates also gives `retryAt`, the later of the end of the wait and the UTC day whose budget can pay, and `waitsForDailyBudget`, whether that day is what it waits for. A retry that was armed and then deferred counts as held. One function decides which checks may run and when, so the stage, the quiet-cycle test, and the surfaces cannot disagree.

`packages/repository-knowledge-runtime/src/freshness-cross-check.ts` bounds and charges each call, `packages/repository-knowledge/src/document-freshness-cross-check.ts` adds an unanswered charge to the candidate's sum, `packages/repository-knowledge/src/document-freshness-debt.ts` sets the wait, and `packages/repository-knowledge/src/document-freshness-contract.ts` holds the field. `packages/repository-knowledge-runtime/src/freshness-cross-check-budget.ts` decides which checks are due and affordable and when the next one runs; `packages/repository-knowledge-runtime/src/freshness-cross-check-schedule.ts` arms only those, `packages/repository-knowledge-runtime/src/freshness-debt-state.ts` reopens a quiet cycle only for them, and `packages/repository-knowledge-runtime/src/freshness-held-candidates.ts` puts the next time on each held candidate. `packages/repository-knowledge/src/document-freshness-surfaces.ts` says which candidates are held, and `apps/cli/src/document-freshness-retry-text.ts` words the time.

## States, privacy, and failure meaning

`DocumentFreshnessCandidateV1.crossCheckUnansweredTokens` is additive and holds a token count only. Absent, no unanswered call was charged. No event, state, or reason is added.

`retryAt` and `waitsForDailyBudget` are computed when a surface is read and are never stored. `retryAt` is null when no call waits for a time. `waitsForDailyBudget` is null when the policy that sets the budget cannot be read: the candidate is still listed, and the text says that the budget is unknown.

## Consequences

- A candidate whose provider call failed is checked again and applied, instead of being rejected and generated again at the cost of another generation call.
- A call that always fails can be charged about 28,500 tokens at 0, 1, 3, 7, and 15 hours, which is most of one default 150,000-token day. After that it is asked after 31, 63, and 127 hours, and so on. The daily budget bounds the first day.
- Three documents whose check always fails use the whole first day between them. They stay visible with the next UTC day as their time, and the stage does not reopen each cycle to find that it cannot pay.
- A candidate that failed before this change has no sum. Its next retry is rejected as before, and its finding regenerates or becomes Lervo debt.

## Verification

`packages/repository-knowledge-runtime/test/document-freshness-cross-check.test.ts` runs a cycle whose cross-check provider fails, then a cycle 61 minutes later: the same candidate is asked again and applied, and the day is charged every call. A second test there leaves too little of the day for a due retry: the candidate stays held, names the next UTC day, and is asked then. `packages/repository-knowledge-runtime/test/freshness-cross-check-budget.test.ts` holds which checks run and the next time of each, and `apps/cli/test/document-freshness-command.test.ts` holds the wording. `packages/repository-knowledge/test/document-freshness-cross-check.test.ts` holds the sum over several failures and the waits of 1, 16, 32, 256, and 384 hours.
