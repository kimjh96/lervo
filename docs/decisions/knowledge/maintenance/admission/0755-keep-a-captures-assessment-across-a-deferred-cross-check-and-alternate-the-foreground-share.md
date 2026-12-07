# ADR-0755: Keep a capture's assessment across a deferred cross-check and alternate the foreground share

Status: `proposed`
Decision date: 2026-12-07
Amends: [ADR-0675](../0675-give-background-knowledge-a-bounded-share-while-turns-run.md) (who gets an open share)
Related: [ADR-0467](../../documents/0467-capture-owner-turns-semantically-in-the-knowledge-resident.md), [ADR-0561](../../../foundation/0561-decide-without-the-owner-cross-check-reversible-effect-notice.md), [ADR-0752](0752-claim-a-convergence-stage-only-while-the-turn-has-its-provider-call.md), [background convergence admission](../../../../specs/background-knowledge-convergence/runtime/discovery-and-progress/execution-and-admission/admission.md), [instruction capture runtime](../../../../specifications/knowledge/instruction-capture/runtime.md), `pli_741cfffd`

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

- It checks admission without spending a call: the turn's quantum, then host admission.
- If either would refuse, it defers with the same codes an assessment uses and reads nothing.
- Otherwise it reads the current catalog and settles the turn from the kept assessment. Its one call goes to the cross-check.

How the cycle handles the record:

- **Budgets.** A kept assessment adds nothing to the assessment counters, because no assessment call ran.
- **Removal.** The cycle removes the file once the turn settles. It also removes any file whose turn left the queue, and does so on every cycle.
- **Failure meaning.** A file that cannot be read or does not match counts as no file, and the turn is assessed again as before. A crash between writing the file and the next cycle leaves at most one file per queued turn, and pruning removes it once the turn is gone.
- **Privacy.** The file holds model output derived from the owner's words. It stays under `.lervo/state/` with the queue file it belongs to, and never enters an event.

The first cross-check disagreement still regenerates the turn (ADR-0561). That path starts a fresh assessment and keeps nothing.

### An open share goes to the class served least recently

Every foreground-share request names a class:

- `owner_turns`: capture assessments and the cross-checks of kept assessments.
- `convergence`: convergence stage calls and background normalization.
- `maintenance`: everything else, and any call that names no class.

The admission database gains one table: `foreground_share_classes(share_class TEXT PRIMARY KEY, granted_at INTEGER, refused_at INTEGER)`. It never holds more rows than there are classes.

- **Grant.** A class that gets the share records `granted_at` and clears `refused_at`.
- **Refusal.** A class refused under the share records `refused_at = now`, the latest refusal. This covers a refusal for spacing, for another class's turn, or for a call already in flight.
- **Who goes first.** An open share refuses a class while another class is still waiting (`refused_at` within the last 30 minutes) and was served less recently. "Less recently" means an older `granted_at`, or never granted. On a tie, the class that is waiting goes first. The refused class records its own refusal, so the next open share comes back to it.

A class stops holding the share 30 minutes (twice the spacing) after its last refusal. One that stops asking therefore delays the others by at most two share intervals. A class that waits alone takes every open share, as before. A refusal dated more than one interval ahead of now follows a clock step back and is ignored, as ADR-0675 ignores such a grant.

Some work waits for the share without asking admission, because it already knows the answer, and it records its refusal anyway:

- A capture whose kept assessment waits for the share.
- A convergence stage settled on an admission wait while a turn runs (`admissionWaitHolds`).
- A due convergence stage that the ADR-0752 check (`stageAdmitted`) does not claim because earlier work spent the worker turn's call while a turn runs. "Due" means queued and available, or leased past expiry. A stage scheduled later records nothing, so an idle queue never holds the share.

Without these records, capture would ask every time and convergence never, and the share would never alternate.

What does not change:

- No event is recorded and no status field is added. `knowledgeProviderAdmissionState` reports the share as before.
- Placement and turn-rejudge calls (ADR-0733, ADR-0745) still bypass the share. Without a running turn, the two-call limit applies and classes play no part.
- **Failure meaning.** If the table cannot be written, admission fails as any admission database failure does, and the call is not admitted.

## Consequences

- A capture whose cross-check waits costs one assessment in total, not one per share.
- While turns run, the shares alternate between capture and convergence whenever both wait. With the 15-minute spacing, each gets a call at least every 30 minutes.
- Change review stays in `maintenance`. It records a wait only when admission actually refuses it, because it has no cheap check for pending work and a recorded wait without work would hold the share for nothing. Within two intervals it still gets a share when it asks at an open one.
- A queue with many owner turns now drains at half the rate while convergence also waits. A turn still never expires while deferred (`pli_7f93d728`).

## Verification

- `packages/repository-knowledge-runtime/test/instruction-capture-stage.test.ts`, "settles a turn whose cross-check waited from its kept assessment":
  - With one call per worker turn, the first cycle assesses the turn, defers its cross-check, and keeps one file.
  - The second cycle makes only the cross-check call, stores the rule, empties the queue, and removes the file.
  - Ignoring the kept file makes the test fail, which is the observed loop.
- `packages/repository-knowledge-runtime/test/foreground-share-fairness.test.ts`:
  - With a turn running throughout, `owner_turns` takes a share. `convergence` is refused and waits, and at the next open share `owner_turns` yields and `convergence` is granted. The share after that returns to `owner_turns`.
  - A wait older than 30 minutes holds nothing.
  - A class that asks alone takes every open share.
  - A due stage that `convergenceStageAdmitted` holds back on a spent quantum records a convergence wait. A stage scheduled later, or a turn with its call left, records none.

## Rollout

1. The kept assessment, the share classes, the tests, and this record land in one pull request (Haru). Orin or Bora reviews it.
2. The fix reaches the Mac with the next CLI release. The table is created on the first admission after the upgrade. Turns queued before then are assessed once more, then kept.
