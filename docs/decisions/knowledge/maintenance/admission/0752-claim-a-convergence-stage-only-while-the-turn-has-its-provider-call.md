# ADR-0752: Claim a convergence stage only while the turn has its provider call

Status: `proposed`
Decision date: 2026-12-07
Amends: [ADR-0493](../0493-schedule-knowledge-maintenance-by-ready-work-and-safe-effects.md) (a scheduling quantum holds one provider call)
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

## Consequences

- A turn whose earlier work spent the call no longer turns a queued stage into a capacity wait, and it no longer opens and closes an assignment for nothing.
- A stage that needs no provider call also waits for a turn with a call left. Before this change, stages after the first already waited this way.
- Convergence still gets a call only in a turn where earlier work leaves one. When agent memory checks or capture take the call in every turn, convergence waits for them. Its status now shows `queued` while it waits, so the wait is visible as backlog instead of a host refusal.

## Verification

- `packages/repository-knowledge/test/knowledge-convergence-owner.test.ts`: while the turn admits no stage, a queued obligation records no stage, claims nothing, and calls no host. After that, one admitted stage runs assessment only, and full admission reaches idle with no failure code. Checking the input only after the first stage makes the test fail.
- `packages/repository-knowledge-runtime/test/maintenance-quantum.test.ts`: a worker turn with no provider call left reports convergence as `queued` and records no `knowledge_capacity_unavailable` stage. Without the resident's input, the same turn reports `waiting_authority`, which is the observed failure.

## Rollout

1. The loop, the resident, the tests, and this record change in one pull request (Sena). Bora reviews it.
2. The fix reaches the Mac with the next CLI release. After installation, an obligation settled before the fix resumes once host admission frees, and later turns no longer settle it on a spent call.
