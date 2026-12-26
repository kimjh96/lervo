# ADR-0984: Start no turn while the computer is critically short of memory

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0700](../../../coordination/work-records/0700-call-agents-only-when-work-changes.md) ("the only timer": one more, while a turn waits for memory)
Amends: [ADR-0873](../../../coordination/work-records/0873-look-at-the-work-records-in-parts-so-a-turns-end-waits-for-one.md) (a repository that does not read can hold others for 15 seconds at most)
Related: [ADR-0956](../../../coordination/work-records/left-programs/0956-end-a-command-that-takes-half-of-the-computers-memory.md), [turns the core starts](../../../../specifications/execution/product-surfaces/ade-core-link/turns-the-core-starts.md), [report contract](../../../../specifications/execution/operating-attention/report-contract.md)

## Context

The owner's Mac has 24 GB of memory and went down twice while agents ran (pli_5f4730d0). Lervo starts an agent's turn as soon as its work calls. Each turn runs a provider with its tool servers, and then tests and builds. Before this decision no code in `apps` or `packages` read how short of memory the computer was, so Lervo went on starting turns on a Mac that was already failing.

ADR-0956 ends one command that takes half of the memory. It says itself that several commands, each under that bound, can still fill the memory together.

## Decision

1. **At the kernel's critical level the core starts no turn.** The level is `kern.memorystatus_vm_pressure_level`, which is what Activity Monitor's memory pressure shows. It is read when a turn is due, once for a repository in one look, and never otherwise.
2. **A held turn stays a pending call.** Nothing is written to the work records, so no state can be left over when a core ends.
3. **Turns that waited start one at a time, 15 seconds apart, the one that waits longest first.** Ten turns that start together the moment the level falls would raise it again. A call that came later waits behind them, in whichever repository it is, so new calls of one repository cannot keep an older one of another waiting. A core that starts within 10 minutes goes on from what the core before it left waiting.
4. **Unknown is neither normal nor critical.** Turns start one at a time while the level does not read, so a failed read cannot stop the team. Within 60 seconds after a critical level it counts as critical, because a Mac that short of memory may not run the program that reads it. A clock that is set back ends each of these time spans, so none lasts longer than it says.
5. **The core looks again every 15 seconds, only while a turn waits.** Nothing tells the core that the level fell, so this is an exception to the rule that the link does not poll. The other is a look 30 seconds after one that could not read something (ADR-0980).
6. **What a look did not see holds nobody back for long.** When the records of a repository with a waiting turn do not read, its turns are not listed as waiting, since nobody knows whether they do. The others wait for it 15 seconds at most. A repository with a waiting turn does not rest under [ADR-0980](../../../coordination/work-records/looks/0980-read-only-the-repositories-where-something-may-have-moved.md), because a look that skipped it would not list its turns either. The core looks for those turns every 15 seconds for 10 minutes, and after that at the looks it makes for other reasons, such as the one 30 seconds after records that did not read. A repository that is gone holds nothing.
7. **It says which turns wait and why**, in the log, in the agent's conversation, and in the owner's list. The reason is one of three: `critical` (the level was critical), `level_unread` (Lervo could not read the level), or `behind_others` (other turns that waited go first). A message the owner writes always goes to its agent.

## Alternatives rejected

- **Holding at the warning level.** macOS reports a warning while it still works well by compressing memory, and core work would wait for no gain. The counts after the release can show otherwise.
- **A fixed number of turns at a time.** Ten turns that read cost little, and two that build cost much. The number would be wrong in both directions.
- **An amount of free memory.** macOS keeps little memory free on purpose. The kernel's level already weighs compression and swap.
- **Ending turns that run.** It takes work away that nobody can give back. ADR-0956 ends the one command that is too large.
- **`memory_pressure`, or a watcher that the kernel wakes.** The first takes longer and prints text to be read. The second needs native code in the core for a wait of at most 15 seconds.

## Measured

On the owner's Mac on 2026-12-26, in the source and not in an installed build: one read of the level took at most 10 ms in 3 runs. `apps/cli/test/turn-memory.test.ts` sets the level on a stand-in computer: at critical, 0 of 2 due turns in two repositories start, and of 3 that waited 1 starts at each 15 seconds after the level falls.

Not measured: a real critical level. The test must not starve the Mac it protects. The installed build is to show it with `work_call_held reason=memory` lines beside the level at that time.

## Consequences

- At a critical level all work that agents give each other stands still, core work too, until the level falls. The owner's list names each turn.
- The last of ten turns that waited starts 135 seconds after the first.
- Turns a provider starts by itself when its background task ends, and the model runs of the knowledge maintenance, do not go through this look and are not held.
- The app's own sentence for the line `work_waits_for_memory` is pli_5f07955f. An app without it shows that it cannot show the notice, with its code.
- On systems other than macOS nothing is read and nothing is held.
