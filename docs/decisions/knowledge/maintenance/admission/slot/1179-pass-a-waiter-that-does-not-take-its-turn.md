# ADR-1179: Pass a waiter that does not take its turn

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0485](../../../semantics/0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md) (a live waiter that does not ask for a free slot loses that turn), [ADR-0602](../../0602-wait-on-change-tokens-and-guard-idle-timers.md) (a waiter also retries where no signal can come), [ADR-0865](../0865-hold-the-process-while-a-full-cycle-admission-wait-turn-runs.md) (the wait it left without an end), [ADR-0960](../0960-show-who-holds-the-knowledge-cycle-slot.md) (a slot that nobody takes), [ADR-0574](../../../../distribution/0574-admit-upgrades-ahead-of-background-knowledge-cycles.md) (a cycle does not stop for an upgrade it went past until that upgrade asks again)
Amends: [ADR-0587](../../../../distribution/0587-abandon-a-background-provider-call-for-a-waiting-upgrade.md) (a holder stops no provider call for an upgrade it went past until that upgrade asks again)
Amends: [ADR-0901](../0901-give-way-before-a-convergence-turn-repeats-a-stage.md) (a turn does not stop between two stages for an upgrade its holder went past until that upgrade asks again)
Amends: [ADR-0982](../0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md) (an upgrade or a repository that the holder went past counts as waiting, for giving way at once and for the time bounds, only once it asks again)

## Context

On 2026-12-31 the host's knowledge cycle slot was free while eight repositories waited, and none of them took it (`pli_abb4d36b`). A scratch resident had registered at 10:07:38Z and stood first. It never asked again, and the resident of 0.111.9 behind it last asked at 11:39:47Z. When the scratch process was ended at 12:05:40Z its row went, and the slot still stayed free. At 12:07:06Z each waiter was sent the wake that a release sends, and the first took the slot in the same second.

The cause is in what the parts are named by. The queue's database is found by the home directory, so every resident of the account shares it. A process's presence stands in its user state directory, and the scratch resident ran with `LERVO_USER_STATE_DIRECTORY`. Between two state directories a presence reads as `unknown`: a wake is not sent, and an exit is not seen. A waiter still waited for those signals alone. Its only timer was the hold of ADR-0865, which ends after about 24.8 days. That record named this case and left it.

`lervo knowledge convergence status` showed the slot as `free`, so nobody could tell a stopped queue from an idle one.

## Decision

- **A wait ends by itself where no signal can come.** When the holder or a waiter ahead lives but its presence cannot be judged from here, the waiter retries on the delay that already serves an earlier release's rows: one second, doubling to at most eight.
- **A free slot is looked at again.** A waiter that finds the slot free and others ahead of it looks again after 15 seconds. If the slot is still free it wakes every waiter ahead, once. After 15 more seconds it may go past those that have not asked since that wake.
- **To ask is not to take.** Each waiter ahead that did ask since the wake gets 15 seconds more, because it goes past the silent ones itself and its turn comes first. When one of them takes the slot, the time of the others starts again. After that time the waiter behind takes the slot, however often those ahead asked.
- **The one passed keeps its place.** Its row stays, so it is admitted at the next free slot it asks for.
- **A holder does not give way to one it went past.** Such a waiter counts as waiting for that holder only once it asks again. A cycle that stopped for a stuck upgrade would otherwise free the slot, take it again, and never get anything done.
- **The status says that nobody takes the slot.** `hostCycleSlot` is `untaken` when nothing holds the slot and somebody waits, with how many wait and since when. `freeSince` is when the last holder gave it back, or when a waiter first found it free after a holder was killed. `silent` lists the live waiters that did not ask for the free slot, by repository, process, and when they last asked. Nobody is listed in the first 15 seconds after the slot came free or was taken, since a healthy waiter's wake may still be on its way. A held slot lists them too, so a stuck process stays visible after others passed it.

`packages/repository-knowledge-runtime/src/full-cycle-admission-silence.ts` owns the time to answer and who may be passed, `packages/repository-knowledge-runtime/src/full-cycle-admission-queue.ts` who is out of reach and whom a holder gives way to, `packages/repository-knowledge-runtime/src/full-cycle-admission-wait.ts` when to look again, `packages/repository-knowledge-runtime/src/full-cycle-slot.ts` the reading, and `apps/cli/src/knowledge-cycle-slot.ts` its names.

## Rejected alternatives

- **Find the queue by the user state directory too.** Two residents of one account would then run full cycles at once, which the queue exists to prevent, and residents of the release before would still use the other file.
- **Keep the presences beside the queue's database.** A process of an earlier release could not judge them, and a stuck process that can be reached would still stop the queue.
- **Remove the row of a silent waiter.** A process that only stood still, as on a busy Mac, would lose its place.
- **Pass only those that do not answer.** The first version did. A waiter that answered and then stopped, or one of an earlier release that answers every wake and goes past nobody, kept the slot from all behind it without an end.
- **Report it in operating attention.** The state lasts about half a minute while any waiter answers, so an item would come and go.

## Consequences

- A slot that a silent waiter ahead does not take is free for about 30 seconds, and about 15 more for each waiter that asked and did not take it, not until a process ends. This happens again after each hold for as long as they stay ahead.
- The timer is armed only while the slot is free and another waiter is ahead, which normally lasts milliseconds.
- A process whose event loop stands still for longer than its time can be passed. It takes the next free slot.
- The admission database gains the table `slot_free`. Earlier releases neither read nor write it.

## Limits

- A waiter of an earlier release goes past nobody. It is served when those ahead of it are gone or answer, and until its process is replaced each waiter behind it needs 15 seconds more.
- A retention slice is still refused while any live waiter waits, a silent one included.
- When every waiter is silent, nobody passes anybody. The status shows them.
- `freeSince` is null when neither the last holder nor a waiter recorded it, as when a holder of an earlier release left and nobody asked since. `silent` is then empty, which means unknown.
- The order between two waiters that both answer rests on their own clocks for the 15 seconds. One that is stopped and goes on later can lose its turn.
- What the scratch resident saw at its one attempt was not recorded. A holder would have given it a timer of at most ten minutes, so it must have found a free slot with another waiter ahead. That is inferred.
- The installed 0.111.10 was looked at once, for 2 hours and 38 minutes from 2026-12-31T22:07Z, with one stopped resident in this Mac's real queue. Nine other cycles took the slot while it waited. It stood first twice and was passed twice, once at once and once after 30.5 seconds, and the status named the free slot and the silent waiter. What many stopped residents add up to was not seen.

## Verification

- `packages/repository-knowledge-runtime/test/full-cycle-admission-silence.test.ts`: a waiter of another state directory takes its turn and gives it on; a silent one is woken once and passed; one that answers every wake and never takes the slot is passed after its own time; the waiters that take it keep their order; a holder gives way to one it went past only once that one asks again; and the status names the silent ones, and nobody right after a change. Its waiters ahead come from `packages/repository-knowledge-runtime/test/full-cycle-admission-fixture.ts`.
- `packages/repository-knowledge-runtime/test/full-cycle-slot.test.ts`: who waits through a long hold is not silent.
- `apps/cli/test/knowledge-cycle-slot.test.ts`: the status of an untaken slot.
- Real processes in a queue of their own, with the time to answer cut to 1 second, on 2026-12-31. Behind a stopped waiter and one stopped 1.3 to 1.7 seconds after the release, a third took the slot after 3.0 to 3.2 seconds in 6 of 6 runs. The first version did not within 30 seconds, in 6 of 6. Behind a stopped waiter and one of the earlier release it took 3.0 seconds, against more than 70. In 8 random runs of six waiters, with up to three stopped at a time, all 48 were served and no two held the slot at once. In 3 runs with waiters of the earlier release among them, 15 of 18 were served and the other 3 were of that release.
