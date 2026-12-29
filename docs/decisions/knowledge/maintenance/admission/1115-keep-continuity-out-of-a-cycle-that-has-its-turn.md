# ADR-1115: Keep continuity out of a cycle that has its turn

Status: `accepted`
Decision date: 2026-12-29
Amends: [ADR-0602](../0602-wait-on-change-tokens-and-guard-idle-timers.md) (a continuity turn waits for its own resident's cycle instead of meeting its lock)
Related: [ADR-1048](../wakes/1048-wake-a-cycle-that-gave-way-after-its-base-delay.md) (a cycle that met a live lock runs again after the base delay), [ADR-0982](0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md), `pli_61a02fdc`

## Context

From 2026-12-27T22:44Z to 2026-12-29T14:20Z the installed knowledge host ended 351 full cycles, and 36 of them, in all 8 repositories, ended `busy` with no reason. Such a cycle waits for the host's one slot, for 10 to 100 minutes on that day, gets it, does nothing, and waits again.

- A watch of the lock files for two hours saw one such end, of flemo at 13:39:25. Its lock was held for 21.6 seconds from 13:39:23 by the resident's own process.
- A resident runs continuity turns beside its cycle, and both take the repository's worker lock. A turn reconciles when a digest of its inputs changed. The digest held the resident's own state, which a reconciliation has not used since ADR-0694 ended host records. That state changes whenever a cycle starts to wait, is admitted, or ends, and the next provider call on the host wakes the turn. So the turn became due at the moment the cycle was admitted.
- On 0.111.3 the cycle of axli ended at 14:47:32.036. A reconciliation began at 14:47:32.419 and wrote its state about four minutes later, in a process that also does all other upkeep.
- The outcome said only `busy`, for a held lock and for a materialization in progress alike, and the lock named a process, never its work.

## Decision

1. **The resident's own state is no input of continuity.** The digest holds only what a reconciliation reads.
2. **A cycle with its turn works alone in its resident.** Once admitted, it lets the continuity turn in flight end, and only then takes the lock. It waits for at most 60 seconds, and stops earlier when the cycle is abandoned or an upgrade waits. A turn that has not ended by then costs the cycle its slot: it ends `busy` and does no work, and its next cycle waits for the turn before it asks for the slot, so only that repository waits. A turn asked for while it works runs once, when the cycle has ended, forced if any of the requests was.
3. **A cycle kept off the repository says by what.** `knowledge_worker_lock_held` carries `heldBy`: the process and the work it holds the lock for. `knowledge_materialization_busy` is another process writing knowledge. `reason` is required in a `busy` outcome.
4. **The lock names its work** in a third line. Older versions read only the first line and compare their own token, so both can run beside each other. Work that a reader does not know reads as `null`.
5. **A turn asks Git with a limit.** The look whether `HEAD` tracks the delegation ends after 10 seconds. The turn then fails, because who writes the delegation is unknown, and a later turn asks again.

## Rejected alternatives

- **Try the lock again for a while.** It hides which work collides, and the turn is still spent on a reconciliation that nothing asked for.
- **Take the state out of the digest and stop there.** A commit during the wait for the slot changes the digest too, and the same provider call wakes the turn.
- **Wait for the turn in flight without a bound.** The waiting cycle has the host's one slot, so a turn that does not end stops the upkeep of every repository and keeps an upgrade out. In a review scene with two repositories neither worked while one turn hung.
- **Give the slot back at once when a turn is in flight.** Most turns are short, and the cycle has waited long for the slot. Of five reconciliations seen on 2026-12-29, three took 3.1, 8.2, and 35.4 seconds, one took 60.7, and one 247.1. The bound of 60 seconds covers the first three. It is a choice from that small sample.
- **Let continuity run without the lock.** It writes the delegation that a cycle's stages are bound to.

## Consequences

- A reconciliation that is due during a cycle comes after it, so it waits for as long as that cycle works. That is bounded only while another repository waits for the slot ([ADR-0982](0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md)). The renewal window of a delegation is 48 hours.
- A continuity turn that meets another process's lock while its resident's cycle waits for the slot looks again after 15 minutes instead of after the cycle.
- An admitted cycle can keep the slot idle for up to 60 seconds while a turn in flight ends. That time counts in its hold.
- A cycle can still lose its slot to a slow turn of its own resident. It then says `knowledge_worker_lock_held`, held by `continuity` in the resident's own process.
- Whether this ends every bare `busy` in the installed host is not shown yet. One installed day tells it, and a remaining one now names its holder.
