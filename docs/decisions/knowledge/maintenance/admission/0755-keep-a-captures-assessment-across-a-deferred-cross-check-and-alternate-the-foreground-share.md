# ADR-0755: Keep a capture's assessment across a deferred cross-check and alternate the foreground share

Status: `accepted`
Decision date: 2026-12-07
Amended: 2026-12-08 (the cross-check runs outside the share, `pli_08f5e775`)
Amended by: [ADR-0787](0787-assess-owner-turns-outside-the-foreground-share.md) (the assessment runs outside the share too), [ADR-0810](0810-run-background-knowledge-one-call-at-a-time-while-turns-run.md) (a refusal keeps a class waiting for five minutes)
Amended by: [ADR-0979](../../documents/capture/0979-store-one-rule-for-what-one-owner-message-says-once.md) (settling a kept assessment may also ask whether a rule from the same words states the new one)
Amended by: [ADR-0782](../../store/0782-supersede-a-held-owner-rule-the-conflict-check-finds-reversed.md) (settling it may also call the conflict check for each held rule)
Amends: [ADR-0675](../0675-give-background-knowledge-a-bounded-share-while-turns-run.md) (who gets an open share)
Related: [ADR-0467](../../documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md), [ADR-0733](../../store/0733-place-a-new-owner-rule-outside-the-foreground-share.md), [ADR-0745](../../store/turn-judgment/0745-judge-unchecked-turns-while-turns-run.md), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0752](0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md), [background convergence admission](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/admission.md), [instruction capture runtime](../../../../specifications/knowledge/instruction-capture/runtime.md), `pli_741cfffd`

## Context

The resident allows one provider call per worker turn (ADR-0752). While a foreground turn runs, host admission grants one share call per 15 minutes (ADR-0675). Owner-turn capture runs first in every worker turn.

A queued owner turn whose assessment plans a durable instruction needs a second call: the ADR-0561 cross-check. That call always found the turn's quantum spent, so `runInstructionCaptureCycle` deferred the cycle, kept the turn queued, and dropped the assessment. The next worker turn with a call assessed the same owner turn again and deferred its cross-check again. The capture never settled, and while turns ran it took every share.

Convergence runs after capture in the same worker turn. It never found a call left, so obligation `kconv_504fcdb9` (`canonical_review`) stayed queued. On 2026-12-07 the Mac's capture queue held 13 owner turns, and the share grant row showed capture's calls through the day.

Two causes compound:

- **The repeated assessment.** A deferred cross-check throws away the work that made it necessary.
- **First come, first served.** Admission grants an open share to whoever asks first, and capture always asks first.

Fixing only the first still lets capture take every share while new owner turns keep arriving. Fixing only the second gives convergence a share, but capture would still spend its own shares assessing the same turn again.

## Decision

### Keep the assessment while its cross-check waits

When a cycle assesses a turn and its cross-check is deferred, the cycle writes the assessment to a private file: `.lervo/state/knowledge/instruction-capture/assessed/<captureId>.json` (mode `0600`). The record holds:

- `schemaVersion: 1`
- `captureId`
- `promptDigest`
- `provider`
- `value`: the parsed assessment
- `openPlanItems`: the plan items the assessment saw
- `assessedAt`

The next cycle that reaches the turn reads the record first. If the record matches the queued turn's `captureId` and `promptDigest`, the cycle does not call the assessment again:

- It checks admission without spending a call: a provider pause, then a call already in flight (one while a turn runs, two otherwise). The cross-check is admitted outside the share and the turn's quantum (see the amendment below), so neither holds it.
- If either would refuse, it defers with the same codes an assessment uses and reads nothing.
- Otherwise it reads the current catalog and settles the turn from the kept assessment. Its only call is the cross-check.

How the cycle handles the record:

- **Budgets.** A kept assessment adds nothing to the assessment counters, because no assessment call ran.
- **Removal.** The cycle removes the file once the turn settles. It also removes any file whose turn left the queue, and does so on every cycle.
- **Failure meaning.** A file that cannot be read or does not match counts as no file, and the turn is assessed again as before. A crash between writing the file and the next cycle leaves at most one file per queued turn, and pruning removes it once the turn is gone.
- **Privacy.** The file holds model output derived from the owner's words. It stays under `.lervo/state/` with the queue file it belongs to, and never enters an event.

The first cross-check disagreement still regenerates the turn (ADR-0561). That path starts a fresh assessment and keeps nothing.

### An open share goes to the class served least recently

Every foreground-share request names a class:

- `owner_turns`: owner-turn work such as agent memory, rule scope, and held review. Neither a capture's assessment ([ADR-0787](0787-assess-owner-turns-outside-the-foreground-share.md)) nor its cross-check (see the amendment below) takes the share.
- `convergence`: convergence stage calls and background normalization.
- `maintenance`: everything else, and any call that names no class.

The admission database gains one table: `foreground_share_classes(share_class TEXT PRIMARY KEY, granted_at INTEGER, refused_at INTEGER)`. It never holds more rows than there are classes.

- **Grant.** A class that gets the share records `granted_at` and clears `refused_at`.
- **Refusal.** A class refused under the share records `refused_at = now`, the latest refusal. This covers a refusal for spacing, for another class's turn, or for a call already in flight.
- **Who goes first.** An open share refuses a class while another class is still waiting (`refused_at` within the last 30 minutes) and was served less recently. "Less recently" means an older `granted_at`, or never granted. On a tie, the class that is waiting goes first. The refused class records its own refusal, so the next open share comes back to it.

A class stops holding the share 30 minutes (twice the spacing) after its last refusal. One that stops asking therefore delays the others by at most two share intervals. A class that waits alone takes every open share, as before. A refusal dated more than one interval ahead of now follows a clock step back and is ignored, as ADR-0675 ignores such a grant.

Some work waits for the share without asking admission, because it already knows the answer, and it records its refusal anyway:

- A convergence stage settled on an admission wait while a turn runs (`admissionWaitHolds`).
- A due convergence stage that the ADR-0752 check (`stageAdmitted`) does not claim because earlier work spent the worker turn's call while a turn runs. "Due" means queued and available, or leased past expiry. A stage scheduled later records nothing, so an idle queue never holds the share.

Without these records, capture would ask every time and convergence never, and the share would never alternate.

What does not change:

- No event is recorded and no status field is added. `knowledgeProviderAdmissionState` reports the share as before.
- Placement and turn-rejudge calls (ADR-0733, ADR-0745) still bypass the share, and so does a capture's cross-check (see the amendment below). Without a running turn, the two-call limit applies and classes play no part.
- **Failure meaning.** If the table cannot be written, admission fails as any admission database failure does, and the call is not admitted.

### Amendment (2026-12-08): the cross-check runs outside the share

#### Cause

After this record shipped in 0.94.0, the shares alternated as intended, yet the Mac's capture queue stayed at 26 to 33 owner turns. The queue was not outgrowing its share. Grouped into exchanges (ADR-0702), the 33 turns were four units of work: one retained owner rule an agent submitted (`kcap_bce6dcf0`), one exchange of 31 messages, and one single message. The cause is the second call.

A capture whose assessment plans a rule needs its ADR-0561 cross-check. The assessment spends the worker turn's one call, so the cross-check always defers, and the kept assessment waits for the next `owner_turns` share, 30 minutes later while convergence also waits. The cycle stops at its first deferral, so every owner turn queued behind the rule waits as well. On 2026-12-08 the retained rule sorted first. It was assessed at 02:12:14Z, its file was kept at 02:12:33Z, and the next `owner_turns` share could come no sooner than 02:43Z. The three exchanges behind it waited for that share, and then for one share each.

#### Decision

The cross-check of the rule an owner-turn assessment planned is admitted with the purpose `owner_rule_cross_check`, on the terms of a placement call (ADR-0733) and a turn rejudgment (ADR-0745):

- It skips the 15-minute spacing and records no share grant or class grant.
- It does not spend the worker turn's one provider call.
- It still runs one call at a time while a turn runs. It waits for a provider pause, the per-repository slot, the delegated budgets and call ceiling, and upgrade preemption, and its admission expires after ten minutes.

This is the same reason ADR-0733 gives: the owner's rules arrive by capture, so a wait on that path is not a root fix. A rule the owner stated settles in the cycle that assessed it, and the turns behind it get the next share.

The bound comes from the structure:

- Each assessment is followed by at most one cross-check.
- A kept assessment is removed on every outcome except a deferral, so it also leads to at most one cross-check.
- The first disagreement regenerates the turn through a fresh assessment, which takes the share again (ADR-0561).

So the share still limits how often a new assessment starts while turns run, and the cross-checks never exceed the assessments.

The kept assessment remains for the cross-check a pause or a call in flight defers. Taking it now checks only those conditions: a pause, one call in flight while a turn runs, or the host's two otherwise. It records no share wait, because it never asks the share.

#### Failure meaning

`knowledge_provider_paused`, `knowledge_foreground_yield` (another call in flight while a turn runs), and `knowledge_capacity_unavailable` (the host's two calls in flight otherwise) keep the turn queued with its kept assessment, as before, and read no catalog. A refused admission leaves no waiting row.

## Consequences

- A capture whose cross-check waits costs one assessment in total, not one per share.
- After the amendment, a rule the owner stated settles in the worker turn that assessed it, and while turns run each share starts one new owner-turn assessment. A worker turn whose assessment plans a rule makes two provider calls, the same as a placement.
- While turns run, the shares alternate between the classes that wait. With the 15-minute spacing and three classes, each gets a call at least every 45 minutes, for every repository on the host together.
- Change review stays in `maintenance`. It records a wait only when admission actually refuses it, because it has no cheap check for pending work and a recorded wait without work would hold the share for nothing. Within two intervals it still gets a share when it asks at an open one.
- A queue with many owner turns now drains at half the rate while convergence also waits. After the amendment, that rate is one exchange per `owner_turns` share, and a rule no longer takes a second share. That rate stayed below the owner turns' arrival, so ADR-0787 takes the assessment out of the share as well. A turn still never expires while deferred (`pli_7f93d728`).

## Verification

- `packages/repository-knowledge-runtime/test/instruction-capture-stage.test.ts`:
  - "assesses a turn and cross-checks its rule while another repository holds the share, outside the quantum": one cycle makes the assessment and its cross-check, stores the rule, empties the queue, and keeps no file. Without `crossCheck: true` on the cross-check call, the test fails, which is the observed wait. ADR-0787 extends this test to the assessment.
  - "settles a turn whose cross-check waited from its kept assessment while the share is spent": a cross-check the provider's usage limit deferred keeps one file. After the pause clears, the next cycle makes only the cross-check while another class holds the share, stores the rule, and removes the file. The assessment counts once.
  - "keeps the assessment while another background call is in flight": while a turn runs and another call holds the slot, the kept cross-check defers with `knowledge_foreground_yield` and records no catalog scan. Once the slot frees, it settles and records one, so the scan is observable.
  - "keeps the assessment without reading the catalog while the provider is paused" and "... while the host's two calls run": the kept cross-check defers with `knowledge_provider_paused` or `knowledge_capacity_unavailable`, records no catalog scan, and keeps its file.
  - Each check before admission is tested on its own: removing the pause check, the in-flight check, or the host-capacity check, or always admitting, fails at least one of these tests. Admission refuses the same cases, so only the absent scan tells the pre-check from admission.
- `packages/repository-knowledge-runtime/test/provider-admission.test.ts`: `owner_rule_cross_check`, like `owner_rule_turn_rejudge`, is admitted while a turn runs with the share spent, records no grant, runs one at a time, and waits for a pause.
- `packages/repository-knowledge-runtime/test/foreground-share-fairness.test.ts`:
  - With a turn running throughout, `owner_turns` takes a share. `convergence` is refused and waits, and at the next open share `owner_turns` yields and `convergence` is granted. The share after that returns to `owner_turns`.
  - A wait older than 30 minutes holds nothing.
  - A class that asks alone takes every open share.
  - A due stage that `convergenceStageAdmitted` holds back on a spent quantum records a convergence wait. A stage scheduled later, or a turn with its call left, records none.

## Rollout

1. The kept assessment, the share classes, the tests, and this record land in one pull request (Haru). Orin or Bora reviews it.
2. The fix reaches the Mac with the next CLI release. The table is created on the first admission after the upgrade. Turns queued before then are assessed once more, then kept.
3. The amendment lands in its own pull request (Haru), reviewed by Orin or Bora, and reaches the Mac with the next CLI release. A file kept before the upgrade is settled by its next cycle without waiting for a share. After the install, the Mac's capture queue is measured to confirm it falls.
