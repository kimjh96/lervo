# ADR-0981: Never take a turn Lervo could not check as checked

Status: `accepted`
Decision date: 2026-12-26
Amends: [ADR-0689](0689-look-at-the-holders-worktree-and-check-an-unchecked-turn-again.md) (which failures leave a turn unchecked), [Lervo ADE coordination](../../../../specifications/execution/product-surfaces/ade-coordination.md) ("When Lervo cannot decide", "Reconciliation")
Related: [ADR-0652](../../providers/hooks/0652-refuse-a-write-lervo-could-not-check.md), [ADR-0679](../0679-hold-only-uncommitted-changes-and-narrow-the-lease-at-a-turns-end.md)

## Context

ADR-0652 and ADR-0689 say that Lervo never passes a check it could not finish. The turn's end still did, in three places:

- **The lookup.** The check first finds the conversation the session writes for. When that failed, the turn ended with the same answer as a session that has no conversation. Two of its reads also hid their own failure: an unreadable repository registry read as "not registered", and a linked worktree Git did not answer for read as a main checkout.
- **The settlement.** The claim log tells which conflicts are new. When it could not settle, for example while another process held its lock, no conflict was named and the turn counted as checked.
- **The deadline.** The check has 6 seconds from the `Stop`'s start, but only Git calls and the scheduler lock looked at the clock. Every other read could start late or hang past it, up to the hook's own limit, where the whole answer is lost.

For each, a test fails when the earlier behavior is put back. How often they happen on a working host is unknown, because the first two left no trace.

## Decision

1. **Null means "not there"; a failure throws.** Every read that finds the conversation follows this. The registry is read as a list, so an unreadable one is a failure. A linked worktree whose Git directory exists and whose coordinates Git did not give fails with `checkout_unreadable`. A directory in no Lervo project, a main checkout, an unregistered project, and a worktree whose Git directory was removed have no conversation, as before.
2. **A failed lookup leaves the turn unverified.** The first `Stop` blocks with the code and the second records the wait of ADR-0689, with an empty `workspaceId` because the conversation is unknown. A write claim whose lookup fails is refused as `claim_unverified`, as ADR-0652 does for any other failure.
3. **A failed settlement names every conflict.** Which ones the log already holds is unknown, so the `Stop` names them all, as the resident's check does. When the final run cannot settle and conflicts remain, the turn ends unverified and its wait keeps the uncommitted paths. The resident then takes up what no log entry holds.
4. **Each operation is a step under one deadline.** `reconciliationSteps` starts no step once the deadline passed. A read still running at the deadline is given up with `reconciliation_deadline_exceeded`. A write that started finishes, because giving it up would leave unknown what it wrote.
5. **The resident's checks and the exit read the launch strictly.** They know the session was launched here, so a launch file that does not read fails with `hosted_launches_unreadable`. The resident tries again on its schedule. An exit that could not check records the wait of ADR-0689, marked `exited`. No later turn checks by itself then, so this wait does not end after an hour. It stays until the session's next check: the resident takes it up when the session is opened again and gives the agent a turn, which the conversation shows, when something conflicts, is still uncommitted, or still cannot be checked. An exit whose check runs drops no wait, because it has no agent to tell. The session host's log gets `session_exit_unchecked` with the code, what it means, and what happens next. When the wait could not be recorded either, the line says so with that failure's code and points to `git status`.

## State, events, privacy, and failure meaning

- **State.** A wait in `turn-check-waits.json` may hold `exited: true`, and its `workspaceId` may be empty. An earlier release ignores the field and drops the wait after an hour.
- **Events.** No event and no event schema changes.
- **Privacy.** The log line carries the session ID and one or two codes, and no path. An exit's wait holds what other waits hold.
- **Failure meaning.** `checkout_unreadable`: Git did not answer for a linked worktree. `hosted_launches_unreadable`: the launch file did not read and names no such session. `reconciliation_deadline_exceeded`: a step would have started, or a read was still running, at the deadline. `turn_check_wait_unrecorded`: the wait of an unchecked turn could not be written, and the failure has no code of its own.

## Consequences

- A `Stop` that used to end silently now blocks once when the registry, Git, or the claim log fails. A failure that lasts also refuses writes in linked worktrees, until the cause is gone.
- A conflict the agent already saw may be named once more after a failed settlement.

## Limits

- Nothing shows an exit's miss before the session is opened again, and one never opened again stays unchecked. The file keeps 64 waits and drops the oldest.
- When a `Stop`'s own wait cannot be recorded, nothing says that at once. The agent already read at the first `Stop` that the turn is unchecked, and the session's next `Stop` checks it again, but the resident does not.
- Recording and dropping the wait run outside the steps, so they may finish after the deadline.
- A read that was given up keeps running in the background until it ends.
- At a `Stop` or a write claim, an unreadable launch file still falls back to finding the conversation by its checkout, since a session Lervo did not launch has no record either.
- One malformed launch record inside a file that reads is skipped, as before.
- A final run that cannot settle and has no conflict leaves the log's pending entries for the next `Stop`.
- A pending-claims read that fails gives an empty list, which can record a refusal event a second time.
