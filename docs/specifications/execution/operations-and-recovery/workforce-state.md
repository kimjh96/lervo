# Workforce State

Repository workforce state uses durable role and agent identity, bounded parent depth, assignments, dependency and path scopes, short scheduler locks, renewable generation-bound leases, exact evidence handoffs, and CAS finalization.

A transition that finds its lock held by another writer tries again for up to 3 seconds, then ends `workforce_busy` and changes nothing. The wait is bounded by time, not by a number of tries, because a holder on a busy host can keep the lock for over a second. A transition whose inputs another writer changed before it took the lock rereads them, for at most 8 attempts, then ends `agent_state_conflict`. Those attempts share the one 3-second wait: after it is spent, a reread still runs, but a held lock ends the transition `workforce_busy`. A writer refused this way has written nothing.

How many simultaneous writers succeed depends on whether they share a process. Measured with assignment creations on one busy Mac, with the shared wait in place (commit `028052142`):

- Separately started processes: 24 of 24 succeeded in each of four rounds, and 48 of 48 in one round.
- One process that starts all of them at once: 10 and 17 of 24 succeeded in two rounds. Why these slow each other down was not measured.

Product code awaits its transitions one after another and starts no such crowd within a process. The resident Lervo process answers the ADE's requests concurrently, so its transitions can overlap when several requests arrive together. How often they do was not measured.

Same-role and mixed-role agents run concurrently only on disjoint scopes. Root agents and subagents use identical transitions.

`assignment.lease.renewed` retains only assignment, agent, lease, generation, and expiry. It excludes task prose, paths, prompts, output, reasoning, and credentials. Missing or rejected renewal leaves the prior lease authoritative until its recorded expiry.

[Assignment recovery and successor execution](../outcome-supervision/implementation/managed-execution/assignment-recovery.md) define exact reopening, retained results, and monotonic lease generations.

Storage mechanics, registry reads, agent transitions, assignment claims, handoffs, and completion reside in separate modules behind the unchanged workforce facade.
