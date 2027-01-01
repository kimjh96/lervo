# Workforce State

Repository workforce state uses durable role and agent identity, bounded parent depth, assignments, dependency and path scopes, short scheduler locks, renewable generation-bound leases, exact evidence handoffs, and CAS finalization.

A transition that finds its lock held by another writer tries again for up to 3 seconds, then ends `workforce_busy` and changes nothing. The wait is bounded by time, not by a number of tries, because a holder on a busy host can keep the lock for over a second. A transition whose inputs another writer changed before it took the lock rereads them, for at most 8 attempts, then ends `agent_state_conflict`. Those attempts share the one 3-second wait: after it is spent, a reread still runs, but a held lock ends the transition `workforce_busy`. A writer refused this way has written nothing.

The kernel holds the lock, through SQLite on `<lock>.sqlite` (`packages/project-storage/src/published-file-lock.ts`), so it ends with its holder. The JSON file `scheduler.lock` or `graph-materialization.lock` beside it keeps earlier Lervo versions out that still run after an upgrade. A file this version left is removed by the next transition, and only the file that was judged is removed: one an earlier version put there meanwhile is put back, and the transition tries again within its wait, then ends `workforce_busy`. An earlier version's file is removed when it is over 60 seconds old and its process has ended on this host. One that is as old but empty, or that names a live process or another host, is never taken: the transition changes nothing and ends `workforce_lock_left`, naming the holder, the time, the path, and the next step, which a write hook's refusal shows too ([ADR-0986](../../../decisions/operations/storage/0986-hold-a-file-lock-through-one-handle-and-the-workforce-lock-in-the-kernel.md)).

A state file is written to a hidden name first and then renamed. A crash in between leaves the hidden file, `.<file>.<process>.<random>.tmp`. `lervo upgrade` removes those whose process has ended, in the workforce home and in each of its folders. Its receipt lists `abandoned_workforce_writes` as applied when a file went, and as skipped with the failure's code when the sweep stopped ([ADR-1002](../../../decisions/operations/storage/crash-leftovers/1002-recover-the-initialization-and-organization-locks-and-staged-workforce-writes.md)).

A change to the agents first writes the event it owes to `agents.owed-event.json` beside `agents.json`, and removes it once the event is recorded. When the process ends in between, the next change to the agents records that event before its own. When another Lervo version changed the agents meanwhile, the next change is refused once with `agent_event_unknown`, which names the event nobody can confirm; running it again succeeds. Changes to assignments and conversation leases have no such note, so a process that ends between their write and their event leaves no event ([ADR-1189](../../../decisions/operations/storage/crash-leftovers/1189-keep-an-agent-change-with-its-event-when-the-process-ends-between-them.md)).

Every SQLite file Lervo creates before opening goes through `packages/sqlite-connection/src/private-file.ts`, which never opens an existing one: closing a second handle would drop the locks the process holds on it. A directory or a link in the place of such a file ends `sqlite_path_not_regular_file`, with the path to move away. The first holder of a file lock (`packages/sqlite-connection/src/file-lock.ts`) leaves SQLite's first page in its file; when it cannot, because a waiting process reads the file, a later holder does. An empty file would make every holder create and delete a journal beside it, which a file watch reports each time.

How many simultaneous writers succeed depends on whether they share a process. Measured with assignment creations on one busy Mac, with the shared wait in place (commit `028052142`):

- Separately started processes: 24 of 24 succeeded in each of four rounds, and 48 of 48 in one round.
- One process that starts all of them at once: 10 and 17 of 24 succeeded in two rounds. Why these slow each other down was not measured.

Product code awaits its transitions one after another and starts no such crowd within a process. The resident Lervo process answers the ADE's requests concurrently, so its transitions can overlap when several requests arrive together. How often they do was not measured.

Same-role and mixed-role agents run concurrently only on disjoint scopes. Root agents and subagents use identical transitions.

`assignment.lease.renewed` retains only assignment, agent, lease, generation, and expiry. It excludes task prose, paths, prompts, output, reasoning, and credentials. Missing or rejected renewal leaves the prior lease authoritative until its recorded expiry.

[Assignment recovery and successor execution](../outcome-supervision/implementation/managed-execution/assignment-recovery.md) define exact reopening, retained results, and monotonic lease generations.

Storage mechanics, registry reads, agent transitions, assignment claims, handoffs, and completion reside in separate modules behind the unchanged workforce facade.
