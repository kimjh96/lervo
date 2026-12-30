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

1. **Null means "not there"; a failure throws.** Every read that finds the conversation follows this. The registry is read as a list, so an unreadable one is a failure. A linked worktree whose Git directory exists, and whose repository neither Git nor its own files name, fails with `coordination_git_unanswered` (until 2026-12-30 `checkout_unreadable`, whenever Git did not answer). A directory in no Lervo project, a main checkout, an unregistered project, and a worktree whose Git directory was removed have no conversation, as before.
2. **A failed lookup leaves the turn unverified.** The first `Stop` blocks with the code and the second records the wait of ADR-0689, with an empty `workspaceId` because the conversation is unknown. A first `Stop` that fails before or beside this check, as when its repository cannot be found, still answers it (`apps/cli/src/terminal-failed-turn-hook.ts`). A write claim whose lookup fails is refused as `claim_unverified`, as ADR-0652 does for any other failure.
3. **A failed settlement names every conflict.** Which ones the log already holds is unknown, so the `Stop` names them all, as the resident's check does. When the final run cannot settle and conflicts remain, the turn ends unverified and its wait keeps the uncommitted paths. The resident then takes up what no log entry holds.
4. **Each operation is a step under one deadline.** `reconciliationSteps` starts no step once the deadline passed. A read still running at the deadline is given up with `reconciliation_deadline_exceeded`. A write that started finishes, because giving it up would leave unknown what it wrote.
5. **The resident's checks and the exit read the launch strictly.** They know the session was launched here, so a launch file that does not read fails with `hosted_launches_unreadable`. The resident tries again on its schedule. An exit that could not check records the wait of ADR-0689, marked `exited`. No later turn checks by itself then, so this wait does not end after an hour. It stays until the session's next check: the resident takes it up when the session is opened again and gives the agent a turn, which the conversation shows, when something conflicts, is still uncommitted, or still cannot be checked. An exit whose check runs drops no wait, because it has no agent to tell. The session host's log gets `session_exit_unchecked` with the code, what it means, and what happens next. When the wait could not be recorded either, the line says so with that failure's code and points to `git status`.
6. **A `Stop` that could record no wait keeps its turn in the repository.** The final run of a turn may be the first that fails, for example when an earlier `Stop` was checked and another hook held the turn. No message told the agent then, and without a wait the resident does not check. The turn is kept in a record of the repository, and `lervo application attention` shows it as `turn_left_unchecked` with both codes and the checkout to look at. The session's next checked turn end drops it. A second block was not chosen, because a failure that lasts would hold the turn forever. When this record cannot be written either, the hook's error output says so with every code.

## State, events, privacy, and failure meaning

- **State.** A wait in `turn-check-waits.json` may hold `exited: true`, and its `workspaceId` may be empty. An earlier release ignores the field and drops the wait after an hour. `.lervo/state/terminal-integration/unchecked-turns.json` is new and private. It holds one turn per session for seven days, at most 64 turns and 256 KiB. An earlier release does not read it.
- **Events.** No event and no event schema changes.
- **Privacy.** The log line carries the session ID and one or two codes, and no path. An exit's wait holds what other waits hold. The record of unchecked turns holds the session ID, the checkout's path, two codes, and the time. The attention item shows a digest in place of the session ID. The hook's error output names the session and no path.
- **Failure meaning.** `coordination_git_unanswered`: Git did not say which repository the checkout belongs to, and its files do not settle it. `hosted_launches_unreadable`: the launch file did not read and names no such session. `reconciliation_deadline_exceeded`: a step would have started, or a read was still running, at the deadline. `turn_check_wait_unrecorded`: the wait of an unchecked turn could not be written, and the failure has no code of its own. `turn_left_unchecked`: a turn ended unchecked and no wait was recorded, so nothing checks it before the session's next turn. `unchecked_turn_unrecorded`: that turn could not be kept in the repository, and the failure has no code of its own. `unchecked_turns_unreadable`: the record exists and does not read, so which turns it holds is unknown. `unchecked_turn_not_dropped`: a turn end was checked, and the session's earlier kept turn could not be looked for or dropped, so it may still be shown.

## Consequences

- A `Stop` that used to end silently now blocks once when the registry, Git, or the claim log fails. A failure that lasts also refuses writes in linked worktrees, until the cause is gone.
- A conflict the agent already saw may be named once more after a failed settlement.

## Limits

- Nothing shows an exit's miss before the session is opened again, and one never opened again stays unchecked. The file keeps 64 waits and drops the oldest.
- A `Stop` that could not record its wait tells the agent nothing in the conversation. The attention report shows the turn, and the resident does not check it.
- When Git does not answer for the repository's root, or the repository's record cannot be written, only the hook's error output says that the turn is unchecked. Whether a provider shows that output is up to the provider.
- A turn stays in the attention report until its session ends a checked turn or seven days pass, even when its changes were committed meanwhile. A record that does not read is not written over, because that would turn the turns it holds into none. Until an agent removes it, a new turn is named only by the hook's error output, beside the item that says the turns are unknown.
- Recording and dropping the wait run outside the steps, so they may finish after the deadline.
- A read that was given up keeps running in the background until it ends.
- At a `Stop` or a write claim, an unreadable launch file still falls back to finding the conversation by its checkout, since a session Lervo did not launch has no record either.
- One malformed launch record inside a file that reads is skipped, as before.
- A final run that cannot settle and has no conflict leaves the log's pending entries for the next `Stop`.
- A pending-claims read that fails gives an empty list, which can record a refusal event a second time.
