# ADR-0849: Close the admission-probe budget by time, and skip a provider it denies

Status: `accepted`
Decision date: 2026-12-19
Amends: [ADR-0536](0536-admit-provider-clis-by-contract.md) (paid probe budget, budget errors during resolution)
Amended by: [ADR-0864](0864-name-why-each-unprobed-provider-candidate-was-skipped.md) (the projection and finding name the spent budget)

## Context

ADR-0536 has a paid Claude probe reserve one call from an admission-probe budget bound to the delegation hash and capped by the delegated call ceiling (8 on the owner's Mac). Convergence budgets are released only when an event closes their obligation: a recorded convergence or a resolved change. No event is ever keyed by a delegation hash, so the admission-probe batch was never released. Its spend only grew, and the batch was fresh again only when a release changed the evaluation logic.

Failed probes are retried after a backoff capped at one hour, and each retry is paid. A few hours of failing probes spent the whole batch. Every later probe was then refused with `normalization_budget_exceeded`. ADR-0536 had resolution propagate that refusal, so each resident cycle that needed a provider failed and asked for recovery.

On the owner's Mac, the knowledge host log holds 93 such failures for the `lervo` repository (pli_18ec77f7). Its budget store `.lervo/state/knowledge/convergence-budgets.sqlite` held 6 rows bound to one delegation hash, one per evaluation logic, two of them at 8 of 8 calls; none had been deleted.

## Decision

- **The admission-probe batch closes by time.** A convergence budget reservation may name a window. The batch's spend closes when that window has passed since its first reservation; the next reservation opens a fresh budget. A paid admission probe reserves with a 24-hour window (`PROVIDER_CLI_PROBE_BUDGET_WINDOW_MS`). Paid probe spend stays bounded by the delegated call ceiling per window. Batches closed by their obligation keep no window and are unchanged.
- **A row spent before windows existed gets one.** A windowed reservation gives every row of its obligation that has no window one, starting at that reservation, including one that is refused. A batch spent before this change reopens one window later. Rows of an earlier evaluation logic, which no reservation reads by batch again, close with that window too.
- **A spent batch skips a provider instead of failing resolution.** Resolution treats `normalization_budget_exceeded` from a probe like a provider pause. It records no rejection for that identity, leaves the cache entry and any pause as they were, and evaluates the next allowed provider. A due pause re-probe that the budget refuses made no call, so releasing its admission returns the re-probe claim the admission took: the pause's attempt count and last attempt time go back, and the refusal does not lengthen its backoff. Earlier, a denied reservation kept the next delay; that was rare while a spent budget failed resolution, but with this decision it happens on every cycle of a spent window and would push recovery past the window by up to the 24-hour cap. When no provider is admitted, the caller ends with `provider_not_admitted`, which every stage already treats as a wait. The cycle ends with that named reason, not a failure that asks for recovery.
- Authority, capacity, and usage-recording errors still keep their scope and propagate.

## Consequences

- A delegation's paid probe spend is at most its call ceiling per 24 hours. It was at most its call ceiling for the delegation's life under one evaluation logic.
- While the batch is spent, the provider projection shows `waiting`, and the `provider_not_admitted` attention finding names it. Recovery needs no action: the next retry after the window closes probes again.
- Closed windowed rows are deleted, so a delegation that keeps reserving does not accumulate rows for past windows or earlier evaluation logics. Rows of a delegation hash that never reserves again keep their last state; no reservation reads them, and the store's 8192-row ceiling bounds them.

## Verification

- `packages/repository-knowledge-runtime/test/provider-cli-probe-budget-window.test.ts` spends the real 8-call batch through failing probes. The ninth retry ends resolution with no admitted provider, no native probe, and no error. A retry after the 24-hour window probes and admits. The skipped provider keeps its cache entry with its failures.
- The same file pauses Claude with an unknown reset while the real batch is spent. Every hourly cycle within the window leaves the pause's next re-probe time unchanged and makes no native probe; the first cycle after the window probes and readmits Claude.
- `packages/repository-knowledge-runtime/test/provider-budget.test.ts` closes a windowed batch after its window, starts a window for a row spent before windows, and keeps an unwindowed batch's spend. It also closes a row of an earlier evaluation logic with its obligation's window and leaves another obligation's row unwindowed.
- `packages/repository-knowledge-runtime/test/provider-pause-reprobe.test.ts` skips every provider a spent budget denies, with no native re-probe and the pause's next re-probe time unchanged.
- Installed acceptance: for 24 hours after this build is installed, the host log shows no `normalization_budget_exceeded` convergence failure.
