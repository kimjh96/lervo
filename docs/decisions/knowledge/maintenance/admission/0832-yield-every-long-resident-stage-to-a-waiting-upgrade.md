# ADR-0832: Yield every long resident stage to a waiting upgrade

Status: `accepted`
Decision date: 2026-12-18
Amends: [ADR-0825](0825-abandon-a-repository-observation-for-a-waiting-upgrade.md) (the abandonment covers every read-only repository observation of a resident cycle, not only convergence discovery), [ADR-0574](../../../distribution/0574-admit-upgrades-ahead-of-background-knowledge-cycles.md) (a stage gives way between its turns and inside a scan, not only at its boundary)
Amended by: [ADR-0982](0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (a long stage also yields to a repository that waits past the bound), [ADR-1173](../cycle-observation/1173-keep-what-a-document-check-read-when-its-turn-ends.md) (an abandoned document check keeps what it read), [ADR-1206](../preparation/following/1206-ask-git-only-what-no-earlier-document-check-was-answered.md) (a document check gives way between its questions too)
Related: [ADR-0587](../../../distribution/0587-abandon-a-background-provider-call-for-a-waiting-upgrade.md) (provider calls), [ADR-0484](../../../operations/services/0484-keep-upgrades-exclusive-with-background-knowledge-work.md) (exclusion)

## Context

On 2026-12-18, the 0.102.0 upgrades of the `lervo` and `plen` repositories failed with `knowledge_cycle_admission_wait_expired`. Resident 80696 (0.102.0, which carries ADR-0825) held the Mac's full-cycle admission from 06:02:31Z and did not yield within the 15-minute upgrade wait.

The knowledge host log records the cost scopes of one resident `lervo` cycle that ended with `knowledge_cycle_yielded_to_upgrade`. Only these scopes ran longer than 60 seconds:

| Scope                            | Calls | Wall time                  |
| -------------------------------- | ----- | -------------------------- |
| Whole cycle                      | 1     | 13,596.2 s (1,159.3 s CPU) |
| `freshness_prepare`              | 1     | 5,231.7 s                  |
| `scan` inside it                 | 2     | 4,516.1 s                  |
| `terminal_skills`                | 1     | 1,797.4 s                  |
| `practice_observation` inside it | 128   | 1,334.6 s                  |
| `catalog` inside it              | 129   | 184.8 s                    |
| `transcript` inside it           | 1     | 101.3 s                    |

Convergence discovery is not among them. ADR-0825 made discovery yield, but two other stages hold the host longer than the upgrade wait:

- Freshness preparation lints the whole repository through `observeDocumentFreshnessFindings`. Its two complete scans took 75 minutes under Background QoS, and nothing inside it checks for a waiting upgrade.
- Terminal skill observation assesses every queued terminal turn in one loop. 128 turns took 30 minutes, and the loop does not check for a waiting upgrade between turns.

Cause in one sentence: ADR-0825 gave only convergence discovery an upgrade check, while freshness preparation and terminal skill observation also run for longer than the 15-minute upgrade wait without a boundary at which the cycle could yield.

## Decision

Every resident stage that can outlast the upgrade wait listens for a waiting upgrade, in one of two ways that depend on what the stage writes.

### Read-only repository observations are abandoned

`observeUnlessUpgradeWaits(source, observe)` in `upgrade-preemption.ts` runs an observation under the abort signal of ADR-0587's watch. Every `scanRepositoryKnowledge` that runs inside it hears that signal through `withRepositoryScansAbandonedBy` in `@lervo/repository-knowledge`, even when its caller passes no signal of its own. The scan checks the signal at the points ADR-0825 names. When the upgrade aborts the observation, the helper rejects with the upgrade preemption error.

Convergence discovery and the freshness preparation's lint observation both run through this helper. The resident worker ends the cycle with health `busy` and reason `knowledge_cycle_yielded_to_upgrade` when any stage rejects with the upgrade preemption error. The freshness stage rethrows that error instead of reporting freshness `unavailable`.

Only an observation that writes no judgment before its reads finish may run under the helper. `lintRepositoryKnowledge` records its evaluation, and `observeDocumentFreshnessFindings` records document lifecycle state, only after every scan completes. An abandoned document check leaves what it read of each file, which holds for those bytes whoever reads it next (ADR-1173), and nothing half-written.

### Terminal skill observation stops between turns

`runTerminalSkillObservationCycle` takes an optional signal and checks it before each turn. A turn in progress completes and removes itself from the queue. The turns not yet reached stay queued for the next cycle. The worker opens the signal through `withUpgradeSignal` and ends the cycle as yielded when the signal aborted.

Practice observation only reads and writes practice state; it does not scan the repository. A check between turns bounds the wait by one turn: 10.4 seconds on average in the trace above.

### Rejected: abandon every scan in the cycle

The whole cycle could run inside `withRepositoryScansAbandonedBy`. Several stages turn a rejected scan into durable state: practice assessment drops the work, the practice stage records a backoff, instruction auto-apply counts an attempt, the knowledge worker settles a job as attention or writes an attempt with backoff, and a convergence stage writes a `private_stage_failure` artifact. An upgrade would then leave failures that did not happen. Each of those stages already yields at its boundary under ADR-0574, so the abandonment stays limited to read-only observations.

## States, privacy, and failure meaning

No event, field, failure code, file, or column is added.

- `knowledge_cycle_yielded_to_upgrade` now also covers a cycle that yielded during freshness preparation or between terminal skill turns.
- An abandoned freshness observation records no `document.freshness.cycle.completed` event and no lifecycle change. The freshness work stays due.
- Terminal turns left in the queue keep their recorded bytes until a later cycle assesses them, as they did before.

## Consequences

An upgrade that arrives during freshness preparation waits about one second plus the time to the next scan check. One that arrives during terminal skill observation waits for the turn in progress. Estimated, not measured: the traced cycle would have yielded within seconds of the upgrade instead of after its whole freshness preparation and its 128 turns.

The read that convergence discovery spent before abandonment is lost, and the next cycle reads again. A document check goes on from what the abandoned one read (ADR-1173).

A stage that is not listed here still yields only at its boundary. The trace shows no other scope above 60 seconds; a stage that grows beyond the upgrade wait needs its own decision.

## Verification

- `scan-abandon.test.ts`: a scan without its own signal, run inside an abandoned `withRepositoryScansAbandonedBy`, lists no further directory. With the surrounding signal removed from the scanner, the test fails.
- `long-stage-upgrade-yield.test.ts`:
  - A terminal skill observation whose signal aborts during its tenth turn removes ten turns and leaves thirty queued. With the check between turns removed, it fails.
  - The real resident worker with a waiting upgrade and 40 slow terminal turns returns `knowledge_cycle_yielded_to_upgrade` before the queue is drained. With the check between turns removed, or with the worker not passing its signal, it fails.
  - The real resident worker whose freshness observation scans until abandoned returns `knowledge_cycle_yielded_to_upgrade`, stops scanning, and records no completed freshness cycle. With the observation run outside the helper, with the scanner ignoring the surrounding signal, or with the worker's top-level preemption branch removed, it fails.
  - The freshness stage called directly, with an upgrade waiting during its observation, rejects with the upgrade preemption error instead of answering `unavailable`. With the stage's rethrow removed, it fails.
  - The real resident worker whose last freshness stage scans until abandoned returns `knowledge_cycle_yielded_to_upgrade`. No stage boundary follows that stage, so only the rejection reports the yield. With the worker's rethrow removed, it fails.
- `baseline-discovery.test.ts` keeps ADR-0825's discovery checks through the shared helper.

Installed verification: after the release that carries this change, the next upgrade on the Mac while a resident cycle runs freshness preparation or terminal skill observation records an admission wait under the 15-minute bound, as tracked in the [release-to-fleet roadmap](../../../../roadmap/operations/release-to-fleet.md).
