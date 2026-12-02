# Closing conversations, and where work goes

Status: `planned`
As of: 2026-12-02

Part of [work records](../work-records.md) ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). It replaces the sweep of ADR-0695, which nothing called, and `lervo workspace done`.

## When a conversation is finished

Only a sub-conversation is closed by itself. The owner closes the others.

It is finished when it had work, and no open record names anyone in it as worker, requester, or whose move it is. A result that still waits for its requester is open. One that never had a record is not finished, so conversations from before the records stay.

Each command that changes a record notes it in the conversation's profile, and takes it back when work comes in. A note looks at every sub-conversation of the project, so a missed one is made up by the next. No timer runs.

## What is checked

The core closes it only for `workspace.retire` with `finished: true`, which the ADE sends and the owner's own removal does not.

1. It is a sub-conversation, and its records say it is finished. Otherwise `conversation_not_finished`.
2. Every worktree of it, its members' included, is checked before anything is removed.
3. Right before each worktree goes, the records and the worktree are both checked once more. Git itself also refuses one with changes.

A worktree may go when Git on this host holds its work and every other file is known to be written again. It stays, with `conversation_kept` and the reason, for:

- a change, or a new file Git does not ignore, also one a flag of the index hides from Git;
- a commit no branch holds, on `HEAD` or left by a checkout or a reset;
- a rebase, merge, cherry-pick, revert, or bisect in progress, or a ref only the worktree has;
- submodules, which are not looked at;
- an ignored file that is not known to be written again, or another repository;
- anything that could not be checked.

A name alone says nothing. Known to be written again are only:

| File                           | Known by                                                          |
| ------------------------------ | ----------------------------------------------------------------- |
| `node_modules`                 | a tracked `package.json` beside it, and an installer's mark in it |
| Cargo's `target`               | a tracked `Cargo.toml` beside it, and Cargo's `CACHEDIR.TAG`      |
| A compiled file under `dist`   | the tracked source under `src` of the same package                |
| `*.tsbuildinfo`                | its content                                                       |
| Lervo's caches, receipts, gate | their exact paths                                                 |
| Claude Code's local settings   | exactly what the core writes                                      |
| The worktree's workstream      | a copy that closing keeps                                         |

No remote is asked. Local commits stay on their branch; a `lervo/…` branch is deleted only when the default branch holds it.

## What is recorded

Before each worktree is removed, the report ([conversation cleanup](../../execution/operating-attention/report-contract.md#conversation-cleanup)) gets the command that brings it back. Refs under `refs/lervo/closed/` hold its commit and its workstream for as long, 30 days. So a close that stops or is killed in between leaves what brings back every worktree that went. When that cannot be recorded, nothing is removed (`conversation_not_recorded`). A worktree that was not removed after all is taken off the record.

Whatever stops a close is in the owner's list with its reason, and leaves the list when the conversation is closed or has work again. The ADE tries again when the work ends again, or when it starts.

## Where work goes

When a conversation is removed, or an agent is retired, its records move in one write by the rules: to whoever asked, or to the owner when that one is gone too. Whoever is gone is given nothing until the owner writes to it.

The worktree or the agent goes first. If the records then cannot be written, twice in a row, the command fails with `work_not_handed_on`, and the work waits in the owner's list. Running the command again retries: an agent that is retired already only has its work handed on. A repository whose records are not on has none to move.
