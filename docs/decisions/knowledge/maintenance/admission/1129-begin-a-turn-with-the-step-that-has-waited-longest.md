# ADR-1129: Begin a turn with the step that has waited longest

Status: `accepted`
Decision date: 2026-12-30
Amends: [ADR-1053](1053-begin-a-turn-with-convergence-after-one-that-never-reached-it.md) (the mark for convergence alone becomes a wait kept for every step)
Amends: [ADR-0982](0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (a spent share no longer stops a turn's first step)
Amends: [ADR-0493](../0493-schedule-knowledge-maintenance-by-ready-work-and-safe-effects.md) (a reserved preparation that a turn did not reach keeps its place)
Amends: [ADR-0978](0978-let-convergence-finish-one-batch-in-a-turn.md) (practice learning and change review no longer always run before convergence)
Amends: [ADR-1028](1028-let-a-convergence-round-finish-past-the-share-of-the-slot.md) (the first step of a turn does not ask for the share)
Amends: [ADR-1061](../wakes/1061-wake-a-turn-that-only-prepared-after-its-base-delay.md) (the woken turn begins with the longest wait, not always with the usual order)
Amends: [ADR-0463](../../documents/0463-refresh-stale-documents-with-evidence-bound-minimal-edits.md) (freshness no longer always runs after per-change intake)
Amended by: [ADR-1144](../../repository/canonicalization/patterns/1144-learn-no-skills-from-practice.md) (the `practice` step is gone, so a turn has one step less)
Related: [ADR-1025](../../documents/freshness/1025-settle-a-stale-document-finding-in-one-reserved-turn.md) (what one reserved preparation does), [ADR-1061](../wakes/1061-wake-a-turn-that-only-prepared-after-its-base-delay.md) (when the turn after it wakes), `pli_85c364e0`, `pli_26972b13`

## Context

A resident turn takes its steps in one order. While another repository waits it starts no further step after 10 minutes (ADR-0982). ADR-1053 let the next turn begin with convergence when a turn had not reached it. Nothing did the same for the steps after convergence or inside the owner-turn work.

On 2026-12-29 the Mac was busy, and single steps used up the share. In `lervo`, after 07:14Z, convergence took 1,199, 1,209, and 1,178 seconds, terminal skills 1,165, and instruction capture 1,176. The turns therefore alternated between the steps at the head of the usual order and convergence:

| Step in `lervo`                | Last ran before 2026-12-29T22:53Z |
| ------------------------------ | --------------------------------- |
| convergence                    | 2026-12-29T21:09Z                 |
| upkeep of agents' memory       | 2026-12-29T07:14Z                 |
| reserved freshness preparation | 2026-12-29T06:05Z                 |
| freshness after convergence    | 2026-12-28T05:50Z                 |

The check of stale documents completed 19 times on 2026-12-28 and 3 times on 2026-12-29, and 88 findings waited. `lervo knowledge freshness status` said only what the last check had found, not that no check had run since.

## Decision

1. **Every step of a turn has a wait.** When a turn begins, each step that is due and not already waiting starts to wait. The wait of the turn's first step ends when it begins, because it has all the time a turn may take. The wait of a later step ends when it ends its work or fails. A later step that is cut, by the 20 minutes, an upgrade, or the death of the process, had only what the steps before it left, so it keeps its place and a later turn begins with it.
2. **A turn begins with the steps that already waited, the longest wait first.** Steps that wait since the same turn keep their usual order, and the steps that did not wait follow in theirs. A turn that reaches everything leaves no wait, so the usual order returns by itself.
3. **The parts of the owner-turn work are steps too.** Each settles its own writes and reads what it needs from what is stored, so any of them can begin a turn.
4. **A turn always begins one step.** The 10 minutes stop every step but the first. A waiting upgrade still stops the first one, and so does a hold past its 20 minutes.
5. **The reserved preparation is due in every third turn, counted from the last one that ended.** One that a turn did not reach, or that was abandoned, stays due. It is passed over, and keeps its place, while the turn has no provider call left for it.
6. **Status shows the last run and the wait.** `lervo knowledge convergence status` lists both for every step as `maintenanceSteps`. `lervo knowledge freshness status` says when the documents were last checked and since when that check waits.

Two bounds follow, and neither names a step or a repository. No limit grows, so no other repository waits longer.

- **To begin.** A step begins within as many turns as there are steps, 19. Each turn ends the wait of its first step, and a new wait goes behind the old ones.
- **To end its work.** By then the step has been a turn's first, or has ended after others. So it ends its work within the same bound when it needs no more than the 20 minutes. One that needs more, while another repository waits in every turn, does not end, as before. It goes behind the others each time and keeps none of them out.

Neither bound holds for a turn that begins no step, or for a preparation while no turn has a provider call for it.

`cycle-step-order.ts` holds the usual order, `maintenance-schedule.ts` the waits, `turn-steps.ts` runs a turn's steps, and `cycle-steps.ts` says what each does. All are in `packages/repository-knowledge-runtime/src/`.

## States, privacy, and failure meaning

- `.lervo/state/knowledge/maintenance-schedule.json` is now version 2. For each step it holds `waitingSince`, `lastRanAt`, and `turnsSince`. It is private local state with no content.
- A part of the owner-turn work that a resident told to stop ended early counts as one that did no work, so it waits anew.
- `lastRanAt` changes only when the step ended its own work. A step that failed, was abandoned, or found that it could not do any keeps the earlier time. Freshness that gave way to convergence is such a step.
- A schedule that is absent, of version 1, or unreadable gives the usual order. Status then says that the last run is unknown, with the code `maintenance_schedule_unreadable` when it could not be read.
- An older CLI does not read version 2. It takes its own usual order and writes version 1.
- A worker that another worker's lock keeps out leaves its steps waiting. ADR-1053 took its mark back there.
- A host that does not own convergence keeps no schedule, as before.

## Alternatives rejected

- **Raise the 10 or the 20 minutes.** The other repositories would wait longer, and a step late in the order would still have no bound.
- **Move freshness forward, or give it a turn of its own.** The next step at the end would then starve. Agents' memory was starved by the same cause.
- **End every wait when its step begins.** The first version of this change did. A step of 15 minutes after one of 8 was then cut in every turn and never came first.
- **Keep the place of every step that is cut.** One that needs more than 20 minutes would begin every turn.
- **A smaller share for each step.** The steps that run long differ from day to day (ADR-0982).
- **Take the resident out of the background band.** It would take the Mac's time from the owner's work.
- **Admit more findings in a preparation.** It does not help a preparation that never begins. Whether one finding is still right once the turns come is a question for the installed count.

## Consequences

- A replay of 20,000 turns drew each step's time from `lervo`'s cycles of 2026-12-28 and 2026-12-29, and cut a step at 20 minutes. Longest gap in turns between two ends of a step's work, before and after:

| Step                           | Another repository waits in half of the turns | In every turn |
| ------------------------------ | --------------------------------------------: | ------------: |
| freshness after convergence    |                                       14 to 5 |       98 to 5 |
| upkeep of agents' memory       |                                        9 to 5 |       18 to 5 |
| practice and change review     |                                       11 to 4 |       24 to 5 |
| reserved freshness preparation |                                        6 to 5 |        6 to 6 |
| convergence                    |                                       10 to 8 |      18 to 10 |
| instruction capture            |                                        4 to 4 |        4 to 5 |
| terminal skills                |                                        2 to 4 |        2 to 5 |

- In every turn contended, convergence ended in 41 of 100 turns after and 36 before, freshness in 36 and 8, and terminal skills in 57 and 75.
- The times of steps that were cut are the times until the cut, so the replay takes them for shorter than they were.
- Freshness after convergence that ends its turn often only gives way to convergence, as ADR-0463 decided. Of the 14 turns of `lervo` that reached it, 13 did. The installed count therefore reads completed preparations.
- Terminal skills therefore wait up to three turns longer on a busy Mac, and instruction capture one. That is the price of the bound.
- The replay treats each time as independent, and the real preparation gap on 2026-12-29 was longer than the replay's.
- A document step can run before convergence. It then uses where convergence was last seen to stand.
- A rule review can run before a capture that would have replaced the text it judges. The new text is then reviewed as any changed rule is.
- An abandoned scan keeps the files it had read (ADR-0838). Whether that makes the next one shorter is not shown: three scans of `lervo` that were cut in a row on 2026-12-29 took 837, 980, and 923 seconds.
- The schedule is written about once for each step that runs, a file of about 3 KB.
- The bound counts turns, not hours. How often a repository gets the slot is not changed here.

## Verification

- `packages/repository-knowledge-runtime/test/every-step-gets-its-turn.test.ts` runs 24 turns in which each long step spends the share. No step waits longer than 7 turns. In the code before this change, instruction capture, agents' memory, and both freshness steps never ran.
- `packages/repository-knowledge-runtime/test/maintenance-turn-order.test.ts` holds, with the real worker, that a step which was cut begins the next turn and then ends, the order after turns that gave way, failed, or were stopped by an upgrade, the bound, the reserved preparation, a turn kept out by a lock, a schedule that does not read, and what status says.
- `packages/repository-knowledge-runtime/test/turn-steps-cut.test.ts` runs 60 turns on a clock with the 10 and the 20 minutes. A step of 15 minutes after one of 8 ends in every second turn. With a step of 25 minutes, every other step still ends at least every fourth turn.
- `apps/cli/test/knowledge-freshness-format.test.ts` holds the line in `freshness status`.
- Not measured yet on an installed CLI. Over one day, count the completed checks of `lervo` and the longest time between two, and read the last run of every step. Before: 14, 19, and 3 checks on 2026-12-27, 28, and 29, with no completed check after 2026-12-29T05:51Z that day.
