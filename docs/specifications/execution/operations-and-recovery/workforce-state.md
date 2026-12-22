# Workforce State

Repository workforce state uses durable role and agent identity, bounded parent depth, assignments, dependency and path scopes, short scheduler locks, renewable generation-bound leases, exact evidence handoffs, and CAS finalization.

A transition that finds its lock held by another writer tries again for up to 3 seconds, then ends `workforce_busy` and changes nothing. The wait is bounded by time, not by a number of tries, because a holder on a busy host can keep the lock for over a second. A transition whose inputs another writer changed before it took the lock rereads them, for at most 8 attempts, then ends `agent_state_conflict`.

Same-role and mixed-role agents run concurrently only on disjoint scopes. Root agents and subagents use identical transitions.

`assignment.lease.renewed` retains only assignment, agent, lease, generation, and expiry. It excludes task prose, paths, prompts, output, reasoning, and credentials. Missing or rejected renewal leaves the prior lease authoritative until its recorded expiry.

[Assignment recovery and successor execution](../outcome-supervision/implementation/managed-execution/assignment-recovery.md) define exact reopening, retained results, and monotonic lease generations.

Storage mechanics, registry reads, agent transitions, assignment claims, handoffs, and completion reside in separate modules behind the unchanged workforce facade.
