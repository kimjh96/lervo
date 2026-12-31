# ADR-1179: Pass a waiter that does not take its turn

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0485](../../semantics/0485-reevaluate-settled-semantic-candidates-once-per-evaluation-contract.md) (a live waiter that does not ask for a free slot loses that turn), [ADR-0602](../0602-wait-on-change-tokens-and-guard-idle-timers.md) (a waiter also retries where no signal can come), [ADR-0865](0865-hold-the-process-while-a-full-cycle-admission-wait-turn-runs.md) (the wait it left without an end), [ADR-0960](0960-show-who-holds-the-knowledge-cycle-slot.md) (a slot that nobody takes)

## Context

On 2026-12-31 the host's knowledge cycle slot was free while eight repositories waited, and none of them took it (`pli_abb4d36b`). A scratch resident had registered at 10:07:38Z and stood first. It never asked again, and the resident of 0.111.9 behind it last asked at 11:39:47Z. When the scratch process was ended at 12:05:40Z its row went, and the slot still stayed free. At 12:07:06Z each waiter was sent the wake that a release sends, and the first took the slot in the same second.

The cause is in what the parts are named by. The queue's database is found by the home directory, so every resident of the account shares it. A process's presence stands in its user state directory, and the scratch resident ran with `LERVO_USER_STATE_DIRECTORY`. Between two state directories a presence reads as `unknown`: a wake is not sent, and an exit is not seen. A waiter still waited for those signals alone. Its only timer was the hold of ADR-0865, which ends after about 24.8 days. That record named this case and left it.

`lervo knowledge convergence status` showed the slot as `free`, so nobody could tell a stopped queue from an idle one.

## Decision

- **A wait ends by itself where no signal can come.** When the holder or a waiter ahead lives but its presence cannot be judged from here, the waiter retries on the delay that already serves an earlier release's rows: one second, doubling to at most eight.
- **A free slot is looked at again.** A waiter that finds the slot free and another ahead of it looks again after 15 seconds. If the slot is still free it wakes every waiter ahead, once. After 15 more seconds it takes the slot when none of them has asked since that wake.
- **The one passed keeps its place.** Its row stays, so it is admitted at the next free slot it asks for. One that answers keeps its turn, also behind one that does not.
- **The status says that nobody takes the slot.** `hostCycleSlot` is `untaken` when nothing holds the slot and somebody waits, with how many wait and since when. `silent` lists the live waiters that did not ask when the slot last came free, by repository, process, and when they last asked. A held slot lists them too, so a stuck process stays visible after others passed it. A slot that passes on normally reads `untaken` for a moment, with nobody silent.

`packages/repository-knowledge-runtime/src/full-cycle-admission-silence.ts` owns the time to answer, `packages/repository-knowledge-runtime/src/full-cycle-admission-queue.ts` who is out of reach and who is passed, `packages/repository-knowledge-runtime/src/full-cycle-admission-wait.ts` when to look again, `packages/repository-knowledge-runtime/src/full-cycle-slot.ts` the reading, and `apps/cli/src/knowledge-cycle-slot.ts` its names.

## Rejected alternatives

- **Find the queue by the user state directory too.** Two residents of one account would then run full cycles at once, which the queue exists to prevent, and residents of the release before would still use the other file.
- **Keep the presences beside the queue's database.** A process of an earlier release could not judge them, and a stuck process that can be reached would still stop the queue.
- **Remove the row of a silent waiter.** A process that only stood still, as on a busy Mac, would lose its place.
- **Report it in operating attention.** The state lasts about half a minute while any waiter answers, so an item would come and go.

## Consequences

- A slot that no waiter ahead takes is free for about 30 seconds, not until a process ends. This happens again at each free slot for as long as the silent process lives.
- The timer is armed only while the slot is free and another waiter is ahead, which normally lasts milliseconds.
- A process whose event loop stands still for more than 15 seconds after the wake can be passed. It takes the next free slot.

## Limits

- A waiter of an earlier release that waits behind a silent one still waits for a signal.
- A retention slice is still refused while any live waiter waits, a silent one included.
- When every waiter is silent, nobody passes anybody. The status shows them.
- What the scratch resident saw at its one attempt was not recorded. A holder would have given it a timer of at most ten minutes, so it must have found a free slot with another waiter ahead. That is inferred.
- The installed CLI has not been looked at.

## Verification

- `packages/repository-knowledge-runtime/test/full-cycle-admission-silence.test.ts`: a waiter of another state directory takes its turn and gives it on, a silent one is woken once and passed, the waiters that answer keep their order, and the status names the silent one. Four of the five tests fail on the code before this change; the fifth is of the new watch alone.
- `packages/repository-knowledge-runtime/test/full-cycle-slot.test.ts`: who waits through a long hold is not silent.
- `apps/cli/test/knowledge-cycle-slot.test.ts`: the status of an untaken slot.
