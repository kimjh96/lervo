# ADR-0735: Retry freshness debt only for a finding the stage still observes

Status: `accepted`
Decision date: 2026-12-06
Amends: [ADR-0598](../../maintenance/0598-keep-an-owner-resident-from-waking-itself.md) (which debt retries reopen the freshness stage)
Related: [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0716](0716-check-living-documents-at-the-commit-and-turn-that-change-what-they-name.md), [issue #762](https://github.com/kimjh96/lervo/issues/762)

## Context

On 0.87.0 the host knowledge worker ran the freshness stage in every `lervo` cycle. From the worker's start at 05:14:52Z on 2026-12-06, 124 of 126 `lervo` cycles logged freshness as `completed` with `findingCount: 1` and `admittedCount: 0`. Freshness took 1,594 CPU seconds of those cycles' 4,534, about 13 seconds a cycle, and each run scanned the repository again.

The stage's own fence closed after every run, so something else reopened it. The store-view freshness state showed what. It held three debts, all `budget_exceeded`, with `retryAt` times from 2026-12-04 to 06:19Z on 2026-12-06, so all were past. Today's budget could still pay for a candidate. `freshnessBackoffDue` therefore reported a due debt retry, and the stage ran.

None of the three debts' findings was among the findings the stage now observes: the state's `firstSeen` held one finding, a different one. A debt is retried only when its finding is admitted. Its `retryAt` moves only when a retry produces a new rejected candidate. A debt whose finding is no longer reported can never be retried, so its past `retryAt` stayed due and reopened the stage on every cycle.

On a copy of the store, four cycles on main ran freshness every time at 8 to 13 CPU seconds a cycle, with 913 to 986 MB resident after each cycle. With this change the same cycles left freshness `unchanged` at 4 CPU seconds, with 628 to 840 MB resident.

## Decision

A debt retry counts as due only while the latest cycle observed the debt's finding, that is, while the finding is in the freshness state's `firstSeen`. Everything else about debt stays as it was: its projection, its record, its backoff and the Lervo debt it reports.

When a change brings the finding back, the change moves the stage's observation key. The stage runs, records the finding in `firstSeen`, and its debt is due again from the next cycle.

`firstSeen` leaves out findings whose documents have uncommitted edits, and holds at most 512 findings. A debt for a finding left out that way waits until a cycle observes it, as its retry would.

## States, privacy, and failure meaning

No state, event, field or failure code is added. A debt for a finding that is gone still shows as Lervo debt. Whether such a debt should be retired is not decided here.

## Verification

`freshness-quiet-cycle.test.ts`: a past-due debt whose finding is not in `firstSeen` leaves `freshnessBackoffDue` false, and the same debt is due once its finding is. The first case fails on origin/main.
