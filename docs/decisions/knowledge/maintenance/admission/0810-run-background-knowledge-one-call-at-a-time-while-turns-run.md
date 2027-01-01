# ADR-0810: Run background knowledge one call at a time while turns run

Status: `accepted`
Decision date: 2026-12-09
Amends: [ADR-0675](../0675-give-background-knowledge-a-bounded-share-while-turns-run.md) (the 15-minute spacing of the foreground share), [ADR-0755](0755-keep-a-captures-assessment-across-a-deferred-cross-check-and-alternate-the-foreground-share.md) (how long a refusal keeps a class waiting)
Amended by: [ADR-0978](0978-let-convergence-finish-one-batch-in-a-turn.md) (convergence may make three provider calls in one resident turn, not one)
Amended by: [ADR-0973](../../store/agent-memory/0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md)
Amended by: [ADR-1065](../../documents/links/1065-compare-decision-records-beside-the-cycles.md) (one comparison of decision records may run beside the one background call)
Amended by: [ADR-0881](0881-give-owner-turn-work-its-own-provider-call.md)
Related: [ADR-0752](0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md), [ADR-0787](0787-assess-owner-turns-outside-the-foreground-share.md), [background convergence admission](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/admission.md), `pli_f2a09582`, `pli_f680263591448e879e12cc33`

## Context

Version 0.96.0 moved owner-turn assessment outside the foreground share (ADR-0787), but background knowledge on the Mac still starved. Since 2026-12-08 the stage record held 119 assessment stages and 25 canonical review stages in `waiting_authority` with `knowledge_foreground_yield`. Normalization debt stood at 1,177 documents, and no convergence obligation completed after 2026-12-05; each one was superseded before it finished.

The cause is the share's spacing. ADR-0675 admits a background call while a turn runs only when the host granted no share call in the last 15 minutes. That was meant as a bound for occasional working stretches. With eight team agents, a turn runs on the host almost all day, so the share became the only background budget: four calls an hour for every repository and every class together. Convergence, owner-turn work, and maintenance alternate over those four calls (ADR-0755), so convergence got 0 to 2 successful calls an hour. Each normalization stage takes three documents, so no ordering of four calls an hour can keep up with the debt.

A second effect stretched the wait further. ADR-0755 keeps a class waiting for 30 minutes (two share intervals) after its last refusal. On 2026-12-09 maintenance was refused once at 01:18:21Z and did not ask again. Its last grant was five hours old, so from 01:27:47Z, when the share opened, the host refused convergence at least nine times between 01:28:48Z and 01:41:15Z in favor of a class that no longer asked.

The spacing protected nothing the team needs. ADR-0675's own evidence shows a background call running for a whole turn did not slow `UserPromptSubmit` or `Stop`; one call at a time is what bounds the interference. Background knowledge used about 0.2 percent of the team's provider usage on the Mac, and the delegated budgets and quota pause already bound its draw.

## Decision

While a foreground turn runs, host admission admits one background call at a time, with no spacing between calls. The next call is admitted as soon as the previous one is released.

- **What stays.** Everything else in admission applies unchanged: provider pauses, delegated budgets and the call ceiling, the per-repository slot, oldest-waiter fairness, upgrade preemption, the ten-minute admission expiry, and the worker turn's one call (ADR-0752). Without a running turn, the two-call limit applies.
- **Class order stays.** An open share still goes first to the class that waits for it and was served least recently (ADR-0755). Placement, turn rejudgment, a capture's assessment and its cross-check still skip the class order, run one call at a time, and record no class grant.
- **A refusal keeps a class waiting for five minutes, not 30** (`FOREGROUND_SHARE_WAIT_MS`). A resident whose cycle waited backs off to its next cycle after 1, 2, 4, 8, and then 15 minutes (`residentReconcileDelay`). Five minutes keeps a waiting class first in line across the first three of those gaps. Past them it asks without priority, which costs little now that the share is open whenever no background call runs. A class that stopped asking holds an open share for at most five minutes. A refusal dated more than five minutes ahead of now only follows a clock step back, so it is ignored.
- **Quota.** Budgets bound the draw, not admission (invariant 10). The delegated daily token budget and the call ceiling stop background calls when spent, and an observed quota limit pauses the provider for every background call, as before.

### New and removed state

- **`foreground_share` is dropped.** The table held the latest share grant for the spacing. Opening the admission database now runs `DROP TABLE IF EXISTS foreground_share`. No field replaces it. The give-back of a grant whose call made no provider call (`foreground-share-return.ts`) restored this row together with the class row; it now restores only the class row.
  - Failure meaning: an older binary on the same host that opens the database recreates the table and spaces only its own share calls. The current binary never reads it, so a mixed host during an upgrade admits no fewer calls than before. An older process that created the table just before a current one dropped it fails that one admission attempt and asks again at its next cycle; the window lasts only until the upgrade restarts the old processes.
- **`foregroundShareNextAt` is removed** from the provider admission state. A share is open whenever no background call is in flight, so there is no time to report.
- **`foreground_share_classes` is unchanged.** It keeps one row per class with `granted_at` and `refused_at`; only the wait it is read with changes. A grant given back still returns its class's row to what it was before, unless a later grant has replaced it, so the class order counts calls rather than admissions.
- No event, status field, or reason code is added.

## Failure meaning

`knowledge_foreground_yield` now means a turn runs and either another background call is in flight or the open share goes to a waiting class. A yield lasts at most until the call in flight is released, and no admission outlives its ten-minute expiry. As before, a yield spends no budget and no attempt, a stage waits for the share instead of recording another failure, and a freshness cross-check stays pending. `providerAdmissionHolds` holds a stage only while a call is in flight, so a stage settled on a yield proceeds in the next cycle after that call ends.

## Consequences

- Background knowledge advances while the team works, one call at a time, instead of four calls an hour. Normalization, assessment, and canonical review proceed whenever no other background call runs.
- The team's turns compete with one background provider process for most of the working day instead of a few minutes an hour. ADR-0675 measured that one call beside a turn does not slow its hooks; the installed measurement in Rollout checks that again under team load.
- Provider usage for background knowledge rises with throughput, up to the delegated budgets. A host whose budget is spent stops background calls until the budget resets, which is the bound the owner set.
- ADR-0675's roadmap criterion, "at most one per 15 minutes while turns run", becomes "one at a time while turns run".

## Verification

- `packages/repository-knowledge-runtime/test/foreground-share-fairness.test.ts`:
  - "keeps every class advancing through an hour of continuous foreground turns": a turn runs for an hour while each class asks once a minute and every call runs 90 seconds. Each class is granted at least nine calls. With the 15-minute spacing restored, convergence gets two and the test fails.
  - "admits the next call as soon as the last one ends while a turn runs": four calls, one after another, are each admitted at once.
  - "replays the Mac's 2026-12-09 stall": maintenance is refused once at 01:18:21 and never asks again; convergence is admitted at 01:28:48, 01:31:10, and 01:41:15, the times the host refused it.
  - "stops holding an open share for a class once its refusal is older than the wait": the refusal holds the share for exactly `FOREGROUND_SHARE_WAIT_MS`.
  - "holds a stage only while the share's call runs": `admissionWaitHolds` reports a wait while a call is in flight and none once it is released, while the turn still runs.
- `packages/repository-knowledge-runtime/test/provider-admission.test.ts`: a running turn gets one call at a time and the next one as soon as the last ends; placement keeps skipping the class order and records no class grant.
- `packages/repository-knowledge-runtime/test/foreground-share.test.ts`: the hold predicate refuses exactly what admission refuses, with no interval after a call.
- Against the previous source, ten of the twelve fairness tests fail.

## Rollout

1. The change, its tests, and this record land in one pull request (Haru), reviewed by Orin or Bora.
2. It reaches the Mac with the next CLI release.
3. After the install, the `lervo` repository's normalization debt (`normalization.pendingDocuments`, 1,177 on 2026-12-09) is measured on the Mac until it falls, together with hourly convergence stage completions and `knowledge_foreground_yield` stage records. The `UserPromptSubmit` and `Stop` stage totals of team turns are compared with the day before the install.
