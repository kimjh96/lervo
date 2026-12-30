# ADR-0787: Assess owner turns outside the foreground share

Status: `accepted`
Decision date: 2026-12-08
Amended by: [ADR-1140](1140-let-each-part-of-the-owner-turn-work-make-the-calls-its-own-bound-allows.md) (the worker turn has no call that its owner-turn work shares, so no call of this decision stands outside one)
Amends: [ADR-0755](0755-keep-a-captures-assessment-across-a-deferred-cross-check-and-alternate-the-foreground-share.md) (which calls take the `owner_turns` share)
Amended by: [ADR-0973](../../store/agent-memory/0973-check-agents-memory-against-the-owner-rules-beside-the-cycles.md) (a check of agents' memory in flight does not defer an assessment)
Amended by: [ADR-1065](../../documents/links/1065-compare-decision-records-beside-the-cycles.md) (a comparison of decision records in flight does not defer an assessment)
Related: [ADR-0675](../0675-give-background-knowledge-a-bounded-share-while-turns-run.md), [ADR-0467](../../documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md), [ADR-0733](../../store/0733-place-a-new-owner-rule-outside-the-foreground-share.md), [ADR-0745](../../store/turn-judgment/0745-judge-unchecked-turns-while-turns-run.md), [ADR-0752](0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md), [background convergence admission](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/admission.md), [instruction capture runtime](../../../../specifications/knowledge/instruction-capture/runtime.md), `pli_08f5e775`

## Context

ADR-0755's amendment moved a capture's cross-check outside the foreground share, and it reached the Mac in 0.95.1. The capture queue still did not fall. On 2026-12-08 it held 26 owner turns at 12:05Z, the oldest from 00:10Z. The `lervo` repository's last assessment ran at 05:56:37Z. In the six hours after that, 38 of its last 40 capture cycles deferred with `knowledge_foreground_yield`, and none assessed a turn.

The share is one row for the whole host, and its class table is one row per class for the whole host. Every repository and every class therefore splits one call per 15 minutes. From 05:50Z to 12:15Z the `owner_turns` class was granted three times: at 06:33Z and 11:11Z for `axli`'s capture, and at 09:12Z for `lervo`'s agent-memory check. With three classes waiting, `owner_turns` gets at most one share every 45 minutes, about 1.3 calls an hour, and every repository on the host takes from that. Owner turns reach `lervo` alone at about 4.5 an hour. No ordering of the share can serve that rate. Alternating the classes only decides who loses.

## Decision

The assessment of a queued owner turn is admitted with the purpose `owner_turn_assessment`, on the terms ADR-0755 gives the cross-check:

- It skips the 15-minute spacing and records no share grant or class grant.
- It does not spend the worker turn's one provider call, so convergence keeps that call.
- It still runs one call at a time while a turn runs. It waits for a provider pause, the per-repository slot, the delegated budgets and call ceiling, and upgrade preemption, and its admission expires after ten minutes.

The reason is the one ADR-0733 gives for placement and ADR-0745 for turn rejudgment: the owner's rules arrive through this assessment, so a wait for a background share is not a bound the owner chose. Capture's own budgets already bound the call, and they stay as they are:

- at most four assessments in a cycle (`MAXIMUM_ASSESSMENTS_PER_CYCLE`),
- twelve an hour,
- sixty a day,
- and the daily token budget.

The arrival rate is also bounded, by the owner's own turns. Turn rejudgment already makes several hundred calls a day on these terms. Twelve assessments an hour per repository adds far less.

The `owner_turns` class keeps the other owner-turn calls that take the share: agent memory, agent feedback and instructions, held checks and reviews, rule scope, and rule enforcement. Its class row and its alternation with convergence and maintenance do not change. Neither a capture's assessment nor its cross-check asks the share, so their waits record no class refusal.

## Failure meaning

An assessment that finds another call in flight while a turn runs defers with `knowledge_foreground_yield`, a paused provider with `knowledge_provider_paused`, and a full host without a running turn with `knowledge_capacity_unavailable`. As before, the deferral keeps the turn queued, reads no catalog, and counts toward no budget. A refused admission leaves no waiting row.

No event, state, or status field is added. The purpose is not persisted; it only selects the admission path.

## Consequences

- While turns run, owner turns are assessed one call at a time as they arrive, up to capture's budgets, and no other repository's share delays them.
- Capture no longer spends the worker turn's call, so convergence in the same worker turn still has it.
- A queue with many owner turns drains at up to twelve assessments an hour, above the 4.5 an hour observed on the Mac. A turn still never expires while deferred (`pli_7f93d728`).
- The other owner-turn calls still share one class, so with three classes waiting they get a call at least every 45 minutes, as ADR-0755 states.

## Verification

- `packages/repository-knowledge-runtime/test/instruction-capture-stage.test.ts`:
  - "assesses a turn and cross-checks its rule while another repository holds the share, outside the quantum": another repository's `owner_turns` call has just taken the share while a turn runs. One cycle still makes the assessment and its cross-check, stores the rule, empties the queue, and keeps no file. Neither call spends the worker turn's call or moves the share's next opening. Without `ownerTurnAssessment: true` on the assessment call, the cycle defers with `knowledge_foreground_yield` and the test fails, which is the observed stall. Without `crossCheck: true` on the cross-check call, it fails as ADR-0755's wait.
  - "reads no catalog for a turn the foreground defers": while a turn runs and another repository's call is in flight, the assessment defers with `knowledge_foreground_yield` and records no catalog scan. Once that call ends, the next cycle assesses the turn.
- `packages/repository-knowledge-runtime/test/provider-admission.test.ts`: `owner_turn_assessment`, like `owner_rule_turn_rejudge` and `owner_rule_cross_check`, is admitted while a turn runs with the share spent, records no grant, runs one at a time, and waits for a pause.

## Rollout

1. The change, its tests, and this record land in one pull request (Haru), reviewed by Orin or Bora.
2. It reaches the Mac with the next CLI release.
3. After the install, the `lervo` repository's capture queue is measured on the Mac until it falls below its 26 turns of 2026-12-08, and the `instruction_capture` usage events are counted per hour.
