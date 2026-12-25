# ADR-0766: Give a freshness candidate's second cross-check round its own budget

Status: `accepted`
Decision date: 2026-12-08
Amends: [ADR-0756](0756-estimate-a-freshness-review-call-by-its-measured-cost.md) (a two-round candidate's budget), [ADR-0557](0557-cross-check-freshness-candidates-in-an-independent-no-capability-session.md) (every round counts inside one candidate budget)
Amended by: [ADR-0914](0914-charge-an-unanswered-cross-check-to-the-day-not-to-its-retry.md) (a failed call takes nothing from its retry)
Related: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0751](0751-bound-a-freshness-request-by-its-token-budget-before-the-call.md), [ADR-0754](0754-page-a-freshness-request-by-whole-changed-path-diffs.md)

## Context

ADR-0561 requires two independent agreeing cross-check rounds before Lervo applies an archive, a `safety_or_policy` hunk, or a user-owned `statement` hunk. Every round counted inside the one `maximumTokensPerCandidate` budget that also paid the generation call. ADR-0756 estimates a round at 7,500 tokens plus 0.375 per request byte and recorded the gap: at the ADR-0751 bound, a 20,000-byte generation request costs about 11,150 tokens and a first round over a 24 KiB excerpt about 13,750, so 5,100 of the default 30,000 remain and the second round settles `unavailable` before its call. The candidate is then rejected with `freshness_budget_exhausted`, after two calls were paid for, on exactly the changes ADR-0561 treats as most consequential.

Lowering the generation bound cannot close the gap. The cross-check input carries up to 24 KiB of evidence excerpts, so two full rounds are estimated at about 35,000 tokens before any generation spend, more than the whole budget. Smaller round excerpts would weaken the independent review that the second round exists for. Whether a candidate needs a second round is known only after generation, so admission cannot reserve it either.

## Decision

1. **A second round brings its own budget.** Generation and the first round share one candidate budget, as before. The round a candidate needs as its second agreement has one more: a round may bring the candidate's `tokensObserved` up to `maximumTokensPerCandidate` times the number of rounds asked so far, its own included. One call is charged at most one candidate budget, so a round's call is bounded by the smaller of what is left of that bound and `maximumTokensPerCandidate`. A round estimated over its call's bound still settles `unavailable` with `freshness_budget_exhausted` without a call, and observed usage above it still rejects the candidate.
2. **The day pays for it first.** Admission still reserves one candidate budget per finding. When generation runs the cross-check in the same turn, the round is bounded by what today's budget had left for the finding, less what generation spent. A round whose call bound today cannot pay stays `pending` without counting a deferral, and a later cycle resumes it against that day's budget, as a pending round already did. Because the call bound never exceeds one candidate budget, every day the stage admits can pay it, so a waiting round never waits for a day that cannot come.

A one-round candidate is unchanged: generation and its single round share one candidate budget. A candidate's spend is bounded by two candidate budgets, and every call stays inside the daily budget.

## States, privacy, and failure meaning

No state, event, or field is added. `freshness_budget_exhausted` keeps its meaning against the round's bound. A second round that waits for the daily budget keeps the candidate `generated` with a `pending` review, the state a capacity wait already used.

## Consequences

- A two-round candidate at the bound gets both rounds: generation 11,150, round one 13,750, and round two with 35,100 tokens left of two candidate budgets, whose call is bounded by 30,000.
- A generation charged 22,300 tokens still leaves its first round 7,700 of one budget, under the 7,500-token fixed part plus the round's bytes, so that round settles `unavailable` without a call.
- A call that fails after reaching the provider is charged its call bound, at most one candidate budget. The daily budget check before the call already requires the day to afford that charge.
- A day budget equal to one candidate budget still finishes a two-round candidate: the second round waits for a day with nothing spent and then runs. Without the call bound it would ask for 35,100 tokens of a 30,000-token day and stay `pending` for good, holding the oldest-first schedule behind it.
- A second round can wait for the next day when the day is nearly spent; the candidate is not applied until it runs.

## Verification

In `document-freshness-fixtures.test.ts`, a Lervo-managed safety edit is charged 11,150 tokens for generation and 13,750 for each round. Both rounds are asked, both record usage, `tokensObserved` is the three calls' sum, the candidate agrees and is applied, and three `resource.usage.recorded` records exist. This replaces the ADR-0756 check that the same edit's second round settles `unavailable`. In the same file, with a 50,000-token day, the second round waits as `pending` after round one and runs once the day has its 30,000-token call bound left; with a 30,000-token day and a 30,000-token candidate budget, it waits after round one and runs on the next day. `document-freshness-cross-check.test.ts` keeps the 22,300-token generation whose round settles `unavailable` without a call.

These mutations each fail at least one of those tests: a round bounded by one candidate budget, two budgets from the first round, the cross-check run without the daily bound after generation, that bound without generation's spend, and a call bounded by the round's whole remaining budget instead of one candidate budget.
