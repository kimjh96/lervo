# ADR-0960: Show who holds the knowledge cycle slot

Status: `accepted`
Decision date: 2026-12-25
Amended by: [ADR-1179](slot/1179-pass-a-waiter-that-does-not-take-its-turn.md) (the status names a slot that nobody takes)
Related: [ADR-0962](0962-read-the-days-ci-runs-outside-the-full-cycle.md) (the first of the three changes this one belongs to), [ADR-0602](../0602-wait-on-change-tokens-and-guard-idle-timers.md) (how the admission is stored and waited for), [ADR-0717](../../../execution/verification/0717-cap-concurrent-heavy-checks-on-one-host.md) (the attention item for the host's other queue)

## Context

One full knowledge cycle runs on the Mac at a time. On 2026-12-25 one repository's cycle held that slot for 9,098 seconds while seven others waited, and nothing showed it. A waiting repository reported `knowledge_cycle_admission_wait`, which does not name whom it waits for. The admission database holds the holder only as a hash of its root, and the cycle's cost line, which names each step, is written after the cycle has ended. Finding the holder and its step took a reading of the host log after the fact.

## Decision

- **The holder says what it does.** A resident's cycle records the step it is in, and since when, beside its row in the admission database. The step has the name the cycle's cost line gives it, to two levels, such as `owner_turns/rule_report`. A changed step is written at most every 5 seconds, because steps change far more often than anybody reads them. A change arms one deadline, so a step that lasts wakes nothing. Between steps the cycle is in none, and that is recorded the same way, so a step that ended is not shown as running. An upgrade and a retention slice, which do one thing, record their own name in the write that admits them.
- **Recording never holds the cycle up.** The write is synchronous and runs on the cycle's event loop, so it does not wait for the database's lock. When another process holds the lock, the write is given up at once, and the step the cycle is in 5 seconds later is written instead. A write that fails never stops the cycle.
- **The step belongs to one hold.** It carries the holder's nonce. A reader takes it only for the hold that is running, so a former holder's step is never shown, and a holder of an earlier release shows an unknown step.
- **The convergence status always shows the slot.** `lervo knowledge convergence status` carries `hostCycleSlot`: `free`, `held` or `unreadable`. A held slot names the repository, since when it is held, the step and since when, how many wait and since when the first of them does. A repository the registry does not name is null, never guessed. When the registry itself could not be read, `registryUnreadable` carries the code, because then nobody knows whether it names the holder.
- **Attention shows it while something waits.** `knowledge_cycle_slot` appears only while another repository or an upgrade waits. A cycle runs most of the time, and an attention report is `current` only when it holds no item, so an item for each cycle nobody waits for would leave no report of this host ever current.
- **An unread slot is unknown.** Only a database that is not there means that nothing holds the slot. One that is out of reach, such as in a closed directory, or that does not read gives `knowledge_cycle_slot_unreadable` with its code, never a free slot.

Reading takes no turn, asks no holder to yield, and creates nothing on a host that never used the admission.

## Alternatives

- **Read the holder's health record.** Each repository keeps its own, so a reader would open every repository's files to learn about one slot, and a record outlives the hold it describes.
- **Write each step as it starts.** A cycle passes many scopes a second at times, and each write opens the database that waiting repositories poll.
- **Add columns to the holder's row.** Earlier releases insert that row by position, and residents of two releases share the database during an upgrade. A table of its own leaves their statements valid.

## Consequences

- A step shorter than 5 seconds may never be shown, and the step shown is usually at most about 5 seconds old. It gets older while other processes keep the database locked each time the holder tries to write.
- This shows a long hold and does not end it. Giving the slot back while others wait, and reporting a hold past its bound, is the third change ([ADR-0982](0982-bound-how-long-one-cycle-holds-the-slot-while-others-wait.md)).

## Verification

- `packages/repository-knowledge/test/process-cost-follow.test.ts`: a run hears its own scopes only, nested, overlapping and through a measurement.
- `packages/repository-knowledge-runtime/test/full-cycle-slot.test.ts`: a free, held, lapsed and unreadable slot, a closed directory, a step kept to its own hold, a step given up at once under another connection's lock, a step that ended, an upgrade's real wait, and a database without the step table.
- `packages/repository-knowledge-runtime/test/loop-progress.test.ts`: a resident records the step of the cycle it was admitted for.
- `apps/cli/test/knowledge-cycle-slot.test.ts`: the holder by name, the item only while something waits, and an unnamed holder told apart from an unread registry.
- `apps/cli/test/knowledge-convergence-command.test.ts` and `apps/cli/test/operating-attention-ownership.test.ts`: the status field, and the actor of both items.

Cost, measured on 2026-12-25 from a worktree on a copy of the installed Mac's admission database (72 KB, load 12, 300 calls each): one step write took 0.54 ms at the median and 0.95 ms at p95, and one reading for eight repositories 0.63 ms and 1.25 ms. A cycle writes at most one step in 5 seconds. The cost in the installed build is not measured yet.

With the database locked by another process for 22 seconds (load 12, one run each), the longest stall of the cycle's event loop was 5,272 ms while a write waited for the lock, and 51 ms now that it does not. Of 420 ticks of 50 ms, 213 ran before and 417 after. The cycle's step was recorded within 7 seconds of the lock's end.

Host cost lines show how much of a cycle no scope names, which is when the step reads unknown. In 0.105.16 to 0.105.20, 0 of 297 cycles had 30 seconds or more outside every named scope. Most cycles of earlier releases did, because the wait for admission had no name then.

The parts are `packages/repository-knowledge/src/process-cost-observation.ts` (which scope a run is in), `packages/repository-knowledge-runtime/src/full-cycle-step.ts` (when a step is written), `packages/repository-knowledge-runtime/src/full-cycle-admission.ts`, `packages/repository-knowledge-runtime/src/full-cycle-admission-hold.ts` and `packages/repository-knowledge-runtime/src/full-cycle-admission-store.ts` (the record), `packages/repository-knowledge-runtime/src/full-cycle-slot.ts` (the reading), `packages/application-contract/src/knowledge-cycle-slot-attention.ts` (the two items), `apps/cli/src/knowledge-cycle-slot.ts` (names, items and text), `apps/cli/src/knowledge-convergence-command.ts` (the status field), and `apps/cli/src/operating-attention-inspection.ts`, `apps/cli/src/operating-attention-projection.ts` and `apps/cli/src/operating-attention-ownership.ts` (the items' place in the attention report and whose they are).
