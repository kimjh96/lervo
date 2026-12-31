# ADR-0752: Claim a convergence stage only while the turn has its provider call

Status: `accepted`
Decision date: 2026-12-07
Amends: [ADR-0493](../0493-schedule-knowledge-maintenance-by-ready-work-and-safe-effects.md) (a scheduling quantum holds one provider call)
Amended by: [ADR-0881](0881-give-owner-turn-work-its-own-provider-call.md) (owner-turn work no longer spends the call convergence needs), [ADR-0893](0893-spend-a-convergence-turn-only-on-stages-that-run.md) (clearing an ended obligation is not a stage), [ADR-0901](0901-give-way-before-a-convergence-turn-repeats-a-stage.md) (stages that make no call need none left), [ADR-0978](0978-let-convergence-finish-one-batch-in-a-turn.md) (convergence may make three calls while the shared one is left), [ADR-0982](0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (past the bound a rejected answer gets no second call)
Related: [ADR-0675](../0675-give-background-knowledge-a-bounded-share-while-turns-run.md), [ADR-0733](../../store/0733-place-a-new-owner-rule-outside-the-foreground-share.md), [background convergence admission](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/admission.md), `pli_445e0669`

## Context

The resident allows one provider call per worker turn (`maximumProviderCallsPerTurn: 1`). Owner-turn work, practice learning, and change review run before convergence in the same turn and share that call. Convergence asked `shouldYield`, which checks the spent call, only between stages (`index > 0`). It therefore claimed its first stage even when earlier work had spent the call. The stage's provider call then threw `knowledge_capacity_unavailable` at its quantum check (`provider-call.ts`, before host admission). That code settles a stage as `waiting_authority`, and a settled stage is queued again only when host admission frees (`dependencyCurrent`). While turns run, ADR-0675 keeps admission held for up to 15 minutes after each share grant. A busy team therefore kept the stage waiting.

Observed on 2026-12-07. Obligation `kconv_504fcdb9` stayed outstanding for 15.6 hours. Most of that wait was correct: foreground share yields while turns ran, a quiet host, and a provider pause that recovered at 02:14Z. Two failures were not correct:

- An agent memory check (`run_memcanon_9df9b35f`, 03:49:43Z) spent the turn's call. Assessment was claimed 19 seconds later and settled at 03:50:02Z with `knowledge_capacity_unavailable`.
- The same pattern occurred again at 05:55:45Z.

The host never refused either call. The turn had no call left to ask with.

## Decision

The convergence loop asks a new `stageAdmitted` input before every stage, the first included. When it returns false, the loop ends without claiming the next stage, and that stage stays queued with no attempt counted. The resident passes `providerQuantum.remaining > 0`. The spent-call check therefore leaves `shouldYield`, which keeps the 30-second budget and the outer yield between stages only, so a turn that admits stages still runs at least one.

- **What the status shows.** A turn that stops this way reports the obligation as `queued`, not `waiting_authority`. The next turn with a call left runs the stage.
- **What is unchanged.** A refusal by host admission, a provider pause, or a foreground share yield still settles as `waiting_authority`, and `dependencyCurrent` still gates its resumption.
- **No new event or state.** The input is an in-process function. Nothing is recorded when it refuses.
- **Failure meaning.** If the input throws, the cycle fails as any convergence failure does. The stage stays queued and unclaimed.

A claimed stage can still need a second call. Assessment and normalization review ask again when their contract rejects an answer, normalization runs one call per shard, and lifecycle classification precedes plan review. Each such call hit the same quantum check and settled the claimed stage as a capacity wait. Two changes close that path:

- **A retry runs outside the turn's quantum.** The retry of a rejected answer passes `retry: true`. It still needs host admission and spends the batch budget, as placement does under ADR-0733, so a rejected answer never wastes the stage. Normalization counts its split retry the same way, but only after the provider was asked: when the contract rejects a multi-document shard's answer, or the provider call itself fails, the compiler asks again one document at a time and marks those calls with the `retry` call option, because a rejected answer is not cached and the shard would otherwise fail the same way every turn until its budget ran out. A call refused before the provider is not split. The runtime marks its error, and the compiler throws it unchanged. One example is the next shard's first call after the turn spent its quantum. That stage records `knowledge_turn_quantum_spent`, and the shard waits for the next turn instead of becoming calls outside the quantum. A shard that starts with one document is a first call and stays inside the quantum.
- **A spent quantum has its own code.** Any other call after the turn spent its quantum throws `knowledge_turn_quantum_spent` instead of `knowledge_capacity_unavailable`. It settles as `waiting_authority` like the other deferrals, but `dependencyCurrent` reports it not current through the stage admission wait check, so the stage queues again at the next cycle whether or not host admission holds. Document route classification defers on it as it does on a capacity refusal. The code carries no field beyond the stage failure record, and it means only that the turn had no call left: the host refused nothing.

## Consequences

- A turn whose earlier work spent the call no longer turns a queued stage into a capacity wait, and it no longer opens and closes an assignment for nothing.
- A stage that needs no provider call also waits for a turn with a call left. Before this change, stages after the first already waited this way.
- A retry inside a running foreground share can still be refused with `knowledge_foreground_yield`, because ADR-0675 grants one share call per interval. That is a real admission wait and stays one.
- Convergence still gets a call only in a turn where earlier work leaves one. When agent memory checks or capture take the call in every turn, convergence waits for them. Its status now shows `queued` while it waits, so the wait is visible as backlog instead of a host refusal.

## Verification

- `packages/repository-knowledge/test/knowledge-convergence-owner.test.ts`: while the turn admits no stage, a queued obligation records no stage, claims nothing, and calls no host. After that, one admitted stage runs assessment only, and full admission reaches idle with no failure code. Checking the input only after the first stage makes the test fail.
- `packages/repository-knowledge-runtime/test/maintenance-quantum.test.ts`: a worker turn with no provider call left reports convergence as `queued` and records no `knowledge_capacity_unavailable` stage. Without the resident's input, the same turn reports `waiting_authority`, which is the observed failure. With one call per turn, a first assessment answer or a first normalization review answer that names a wrong source is asked again in the same turn, and no stage records `knowledge_capacity_unavailable` or `knowledge_turn_quantum_spent` before idle. Without the retry exemption both tests fail.
- `packages/repository-knowledge-runtime/test/maintenance-quantum-shards.test.ts`, split retry: with one call per turn, a two-document shard whose answer omits a document and both single-document retries run in one turn, and no stage records `knowledge_turn_quantum_spent` or `normalization_budget_exceeded`. Without the split retry's `retry` option the shard repeats every turn and the test fails. With three documents, the shard that starts with one document waits for the next turn and its stage records `knowledge_turn_quantum_spent`; exempting every one-document call instead makes that test fail. With four documents in two shards, the second shard's refused first call is not split: each turn makes at most one call, the shards run as `[2]` and then `[2]`, and the stage records `knowledge_turn_quantum_spent`. Splitting a refused call makes that test fail. With two documents whose shared call fails at the provider, the failed call and both one-document retries run in one turn as `[2, 1, 1]`. Marking that error refused, or marking every error, makes that test fail. `packages/repository-knowledge/test/document-normalization.test.ts` keeps the split after a provider failure and checks that a call marked refused is thrown without a split.
- `packages/repository-knowledge-runtime/test/provider-call-abort.test.ts`: a call on a spent quantum throws `knowledge_turn_quantum_spent` before admission and reservation, and a retry on the same quantum runs, reserves the budget, and leaves the quantum unchanged.
- `packages/repository-knowledge-runtime/test/settled-stall-reevaluation.test.ts`: while host admission holds after a share grant, a stage settled with `knowledge_capacity_unavailable` stays held and one settled with `knowledge_turn_quantum_spent` is not current. Removing that check from `stage-admission-wait.ts` makes the test fail.

## Rollout

1. The loop, the resident, the tests, and this record change in one pull request (Sena). Bora reviews it.
2. The fix reaches the Mac with the next CLI release. After installation, an obligation settled before the fix, such as `kconv_504fcdb9`, keeps its recorded `knowledge_capacity_unavailable` and resumes once host admission frees; no record is migrated. Later turns no longer settle it on a spent call.
