# ADR-0881: Give owner-turn work its own provider call

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0493](../0493-schedule-knowledge-maintenance-by-ready-work-and-safe-effects.md) (a scheduling quantum holds one provider call), [ADR-0752](0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md) (owner-turn work and convergence share the turn's call)
Amended by: [ADR-0951](../../store/agent-memory/0951-give-the-check-against-canon-calls-of-its-own-and-ask-first-about-what-reaches-agents.md) (the check of agent memory against owner rules does not spend the call of owner-turn work), [ADR-0978](0978-let-convergence-finish-one-batch-in-a-turn.md) (convergence may make three calls while the shared one is left), [ADR-1025](../../documents/freshness/1025-settle-a-stale-document-finding-in-one-reserved-turn.md) (the reserved freshness preparation may make eight)
Amended by: [ADR-1140](1140-let-each-part-of-the-owner-turn-work-make-the-calls-its-own-bound-allows.md) (each part of the owner-turn work makes the calls its own bound allows)
Amended by: [ADR-1144](../../repository/canonicalization/patterns/1144-learn-no-skills-from-practice.md) (practice learning is gone, so it shares no call)
Related: [ADR-0755](0755-keep-a-captures-assessment-across-a-deferred-cross-check-and-alternate-the-foreground-share.md), [ADR-0810](0810-run-background-knowledge-one-call-at-a-time-while-turns-run.md), [ADR-0871](../../repository/canonicalization/scope/0871-let-normalization-debt-reach-its-own-stages-without-canonical-assessment.md), [background convergence admission](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/admission.md), `pli_1d310a0f`

## Context

The resident gives each worker turn one provider call. Owner-turn work runs before convergence in the same turn and spent that same call. ADR-0752 named the consequence: when agent memory checks take the call in every turn, convergence waits for them.

That happened on the Mac. In 13 cycles of the `lervo` repository between 2026-12-22T03:26Z and 08:01Z (installed 0.105.1), every cycle ended `processed` with the canonical assessment stage `queued` and no stage record. The usage events show 12 `agent_memory_canon_check` calls between 03:21Z and 07:59Z and no convergence call. They precede 12 of the 13 cycles; no usage event shows what the 06:50Z cycle spent its call on. The last convergence call was at 2026-12-21T11:38:09Z. Normalization debt rose from 1,305 to 1,312 documents.

Two existing mechanisms could not help:

- **The class order of the foreground share (ADR-0755, ADR-0810).** A held-back stage records that convergence waits, and that wait lasts five minutes. The observed cycles were 6 to 50 minutes apart, so the wait had expired before owner-turn work asked again.
- **The next cycle.** A stage that was already due when the cycle began does not wake the resident (ADR-0602). An unclaimed stage therefore also starts no cycle of its own.

ADR-0871 removes normalization debt from canonical assessment, but its normalization stages need the same call, so they would wait the same way.

## Decision

A worker turn holds two quanta of the same size. Owner-turn work spends one. Practice learning, change review, convergence, and document upkeep share the other. A resident gives each one call.

- **What is unchanged.** Every call still needs host admission: one background call at a time while a turn runs, two across the host otherwise, one per repository. The class order, provider pauses, delegated budgets, the call ceiling, and upgrade preemption apply as before. Calls that ran outside the turn's call still do.
- **What a turn may now cost.** At most two calls inside the quanta instead of one, one after the other. The check for another repository that waits for the host's full cycle runs between convergence stages, as before.
- **No new event, state, or reason code.** `knowledge_turn_quantum_spent` now means that the quantum of the caller's own side is spent.

### Alternatives

- **Keep a class waiting longer than five minutes.** ADR-0810 shortened that wait because a class that stopped asking held an open share. A longer wait restores that defect, and on a quiet host the class order does not apply at all.
- **Run convergence before owner-turn work.** With more than 1,000 documents of debt, convergence would take the call in every turn and agent memory would starve instead.
- **Alternate the call between turns.** It halves the pace of both sides and needs durable state for whose turn it is, while admission already bounds what runs at once.

## Consequences

- Convergence can claim a stage in every turn that host admission allows, whatever owner-turn work does. A stage it settles queues the next one inside the cycle, which wakes the resident again.
- Background provider use rises with that progress, up to the delegated budgets.
- Practice learning, change review, and a reserved freshness preparation can still spend the shared call before convergence. Practice learning and change review yield while a turn runs, and the preparation is reserved only after two convergence turns, so none of them takes every turn on a working host. Whether practice learning can do so on a quiet host was not measured.

## Verification

- `packages/repository-knowledge-runtime/test/convergence-own-call.test.ts`: owner-turn work spends its whole quantum in every turn, once while a foreground turn runs and once on a quiet host. Convergence still reaches currency, owner-turn work is offered one call in each turn, and no turn makes more than one other call. With one shared quantum both tests fail with convergence left `queued`.
- `packages/repository-knowledge-runtime/test/maintenance-quantum.test.ts` and `foreground-share-fairness.test.ts` pass unchanged in behavior.

## Rollout

1. The worker, the test, and this record land in one pull request (Haru).
2. The change reaches the Mac with the next CLI release, together with ADR-0871.
3. After the install, normalization stage records and `normalization.pendingDocuments` of the `lervo` repository are read per cycle, against 1,312 documents at 2026-12-22T08:01Z. The pace after both changes is unknown until then.
