# ADR-1212: Keep a served hook's knowledge stores open

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0602](../../../knowledge/maintenance/0602-wait-on-change-tokens-and-guard-idle-timers.md) (a writer that commits more than once keeps the writing end of each subscriber's FIFO, where it opened and closed it for every ping)
Related: [ADR-1207](1207-write-a-file-only-when-something-changed-and-keep-a-busy-one-open.md) (the goal and the first step), [ADR-0677](../../../execution/providers/hooks/0677-serve-concurrent-hooks-in-context-server-lanes.md) (the processes that serve hooks), `pli_b20d09b78aff2f80394c534b`

## Context

ADR-1207 removed the writes that change nothing and left the event stores that are opened for each hook. macOS reports a written file to its file event service when the file is closed. A hook that records one delivery therefore caused a report for the store's log, one for its index, and one for the FIFO of each subscriber, although the hook's process, the context server or a lane, lives on and opens the same store for the next hook.

In 480 seconds of samples of the installed 0.111.12 on 2027-01-01, the knowledge stores' database files and FIFOs were named in rounds at 0.25, 0.23, and 0.32 a second. An estimate that takes them out of the samples, after the writes of ADR-1207, of what is sent back, and of delivery state, lowers Lervo's share from 3.84 to 3.21 rounds a second.

## Decision

1. **Each process that serves hooks keeps the knowledge stores it opens** (`packages/project-storage/src/knowledge-store-keeper.ts`), until it exits. A caller still opens and closes; closing ends its use and leaves the store open.
2. **What is kept is never older than what an open would find.** Each use asks the checkout again which store it has and which event schema it writes, and looks whether the database at that path is still the file that is open. Another file, or none, is opened anew. The old one closes when its last use ends. The file is the one that stood there before the open began: one that took its place during the open is told apart by the next use, where a look after the open would take the new file for the open one and every later event would go to the file that is gone. No file at the path is never the same as none before the open: the open made one, and it was removed.
3. **Callers that wait differently for the write lock share no connection**, because that wait belongs to the connection. A tool hook keeps its shorter wait.
4. **At most eight stores stay open** in a process. One more closes the store whose last use is the longest ago. No timer closes one.
5. **The keeper reaches a hook through the run that serves it** (`apps/cli/src/terminal-kept-knowledge-stores.ts`), not through a global of the process. A hook in a process of its own has no keeper and opens and closes its store as before.
6. **An event store keeps the writing end of each FIFO it pings** (`packages/event-store-sqlite/src/change-channel-ping-writers.ts`), until the store closes, the FIFO is gone, or another one stands in its place. `EPIPE` on a kept end proves what `ENXIO` proves on an open: nobody on this kernel reads it, so the FIFO of a dead subscriber is removed by the same rules. Any other failed write lets go of the end, and the next ping opens it again.

## Alternatives

- **One connection for both waits, with the wait set for each statement.** Two hooks of one process may overlap while a judgment is parked, and one would change the other's wait.
- **Close a store after some idle time.** It needs a timer in a process that has none for this, and an idle open store writes nothing.
- **Keep the project's own event store open too.** Hooks write it less often: an estimate gives 0.10 rounds a second. It is left until a count asks for it.

## Consequences

One script stored an event 20 times in a real store, 0.2 seconds apart, with two subscribers and another process's connection open. It was run twice each way, side by side, at a load of about 28.

|                                    | Opened each time | Kept       |
| ---------------------------------- | ---------------- | ---------- |
| Rounds of the file event service   | 25, 25           | 6, 8       |
| File events                        | 84, 83           | 26, 27     |
| Median time of one store, ms       | 3.11, 7.48       | 1.74, 1.81 |
| Wakes that reached the subscribers | 40 of 40         | 40 of 40   |
| Events in the store                | 20 of 20         | 20 of 20   |

- A process that serves hooks holds up to eight stores open: their files, SQLite's page cache, and one descriptor for each subscriber.
- A kept connection does not delay the store's checkpoints: no transaction stays open between two uses.
- A subscriber that reads its FIFO with no writing end of its own would see no end of file while a kept writer lives. Lervo's subscribers open theirs for reading and writing, so they never saw one.
- A store that its first use creates is opened once more by the next one.
- **Limit:** in an event database of format 4, each open also opens and closes the database file to protect it, which lets go of the locks that the same process holds through a kept connection ([ADR-0986](../0986-hold-a-file-lock-through-one-handle-and-the-workforce-lock-in-the-kernel.md)). The knowledge store has format 3. Moving it to format 4 has to settle this first.
- **Not reached by this decision alone.** The estimate after it is 3.21 rounds a second, or 2.74 by the other way of counting, and both assume the writes of sent-back calls and delivery state are fewer, which they are not yet.
- **Unknown:** the rounds of an installed day, which `pli_c5218330` counts, and what the kept stores change in the hook times, which `pli_a7d83800` counts.

## Verification

- `packages/project-storage/test/knowledge-store-keeper.test.ts`: uses share one store, also at once; a replaced or removed database is opened anew, also one replaced while it was being opened, or removed after its first use made it; a store in use closes only after its last use; directory, schema, and wait are told apart; the ninth store closes the one unused the longest; a failed open is not kept.
- `packages/event-store-sqlite/test/change-channel-ping-writers.test.ts`: one ping a commit through the end opened first; another FIFO in its place is reached; the FIFO of a subscriber that went is removed; the ends close with the store.
- `apps/cli/test/terminal-kept-knowledge-stores.test.ts`: the server and a lane open every store of a hook through their own keeper, also after the hook waited; a hook in its own process does not. `apps/cli/test/terminal-context-serve-warming.test.ts` runs the server's hooks with a keeper.
