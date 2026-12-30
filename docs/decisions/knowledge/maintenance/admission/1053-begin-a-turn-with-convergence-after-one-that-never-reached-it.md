# ADR-1053: Begin a turn with convergence after one that never reached it

Status: `accepted`
Decision date: 2026-12-28
Amends: [ADR-0982](0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (the steps before convergence cannot use up the share in two turns in a row)
Amends: [ADR-0493](../0493-schedule-knowledge-maintenance-by-ready-work-and-safe-effects.md) (a turn that begins with convergence neither prepares nor counts toward the next reserved preparation)
Amends: [ADR-1036](../cycle-observation/1036-record-where-convergence-stood-when-its-turn-ends.md) (a turn that only prepared no longer records the last observation again)
Amends: [ADR-0978](0978-let-convergence-finish-one-batch-in-a-turn.md) (practice learning and change review follow convergence in a turn after one that never reached it)
Amended by: [ADR-1059](../cycle-observation/1059-keep-where-convergence-stands-when-an-upgrade-ends-its-turn.md) (a `busy` outcome can carry `convergenceObservedAt` too)
Amended by: [ADR-1061](../wakes/1061-wake-a-turn-that-only-prepared-after-its-base-delay.md) (a turn that a reserved preparation ended says so, and wakes after the base delay)
Amended by: [ADR-1065](../../documents/links/1065-compare-decision-records-beside-the-cycles.md) (requested comparisons are no longer a step of a turn)
Amended by: [ADR-1129](1129-begin-a-turn-with-the-step-that-has-waited-longest.md) (every step has a wait, and the longest wait begins a turn)
Related: [ADR-1028](1028-let-a-convergence-round-finish-past-the-share-of-the-slot.md) (a round that began finishes), [ADR-0881](0881-give-owner-turn-work-its-own-provider-call.md) (owner-turn work has a call of its own)

## Context

A resident turn takes its steps in one order: terminal skills, a reserved preparation, owner turns, requested comparisons, practice, change review, and then convergence. ADR-0982 gives a turn 10 minutes while another repository waits, and starts no further step after that. It accepted that the steps before convergence could use up the share, because a replay of 715 cycles showed that never more than twice in a row for one repository.

The installed CLI shows more. In `lervo`, 12 cycles ran from 2026-12-27T15:05Z to 21:41Z. In three of them (19:17Z, 19:54Z, 21:40Z) the steps before convergence spent the share, and convergence never began. Terminal skills took 333, 369, and 301 seconds, owner turns 168, 69, and 318, and requested comparisons 90, 105, and 0. The first two were two turns in a row. Nothing in the order made the third turn different, so nothing bounded the run: each turn began again with the same steps, and those steps have new work in every turn of a busy repository.

Three more of the 12 cycles (15:11Z, 16:44Z, 18:29Z) ended after a reserved preparation. Each recorded the last observation of convergence again under the present time. The status command then showed a refusal of 02:27Z as if it had been observed at 18:29Z, and the cause was looked for in the wrong place.

## Decision

1. **A turn begins with convergence when the turn before it ended without reaching convergence.** The usual order returns with the turn after it.
2. **The mark is set when a turn starts, and cleared when convergence begins.** A turn that gives way, fails, is stopped by an upgrade, or dies before that point leaves the mark behind and needs no write of its own. The reason does not matter, so there is no list of reasons.
3. **A turn that begins with convergence reserves no preparation and does not count toward one.** The other steps follow convergence: owner turns, requested comparisons, practice, and change review, then the document steps, and terminal skills last.
4. **A reserved preparation that ends its turn clears the mark.** It is the turn ADR-0493 reserved, and the next turn takes the usual order.
5. **A worker that converges nothing leaves no mark.** A host that does not own convergence neither reads nor writes the schedule, because its turns have only the one order. A worker that another worker's lock keeps out takes back the mark it set, because the worker that holds the repository takes the turn. A mark it found stays.
6. **A turn that did not look at convergence records nothing about it.** Its outcome carries the last observation, with the time of that observation in `convergenceObservedAt`. Only when no observation exists does it look, and records what it found.

ADR-1129 replaced the mark and names the files that own the order now.

## States, privacy, and failure meaning

- `convergenceOverdue` is a new boolean in `.lervo/state/knowledge/maintenance-schedule.json`. It is private local state and holds no content. A schedule that is absent or cannot be read means the usual order, as on a first turn. A schedule that cannot be written fails the turn of a host that owns convergence, now before its first step instead of after the steps that take in new work.
- `convergenceObservedAt` is a new optional field of a `processed` outcome. Absent means this turn made the observation itself.
- An older CLI ignores the mark and drops it at its next write, which gives the usual order.

## Alternatives rejected

- **Always begin with convergence.** Owner turns and requested comparisons would wait behind convergence in every turn, and an agent waits for those answers.
- **Give each earlier step a smaller share.** Each step added later would need its own limit, and the sum would still have to be kept below the share by hand.
- **Raise the 10 minutes.** The other repositories would wait longer in every turn, and the steps before convergence would still have no bound.
- **Count the starved turns and act on the third.** A second turn without convergence already repeats the first one's work and brings nothing new.

## Consequences

- The other steps wait longer in a repository whose turns keep running out of their share. A simulation of 1,200 turns, with another repository waiting in 90% of them, gives the longest gap in turns between two runs of a step, before and after: convergence 14 and 2, owner turns 1 and 3, reserved preparation 2 and 5, comparisons 5 and 9, practice 8 and 12, change review 11 and 13, terminal skills 0 and 1. Turns without convergence that followed another such turn fell from 119 to 0. With another repository waiting in half of the turns they fell from 39 to 0, and the preparation gap again went from 2 to 5. Practice and change review share one provider call with convergence, so in a turn that begins with convergence they may find it spent.
- A reserved preparation followed by a turn that gives way early still makes two turns in a row without convergence. The third begins with it.
- A turn that keeps ending before its first step, for example because upgrades follow one another, still reaches nothing. The mark stays until convergence begins.
- A turn writes the small schedule file at most twice more.

## Verification

- `packages/repository-knowledge-runtime/test/convergence-first.test.ts` holds the order of the steps after a turn that gave way, failed, or was stopped by an upgrade at each point, the return to the usual order, the reserved preparation, the host that owns no convergence, the worker that another one keeps out, the schedule that cannot be written, and the observation that a turn of preparation leaves as it was.
- Not measured yet on an installed CLI. Count, over one day and for each repository, the turns that gave way without a convergence stage, and how many followed another such turn. The target is none. Check that the status command shows the time of the last real observation.
