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

1. It is a sub-conversation, its records say it is finished, and the report can be written. Otherwise `conversation_not_finished`.
2. Every worktree of it, its members' included, is checked before anything is removed.
3. Each is checked once more right before it is removed, and Git itself refuses one with changes.

A worktree may go when Git on this host holds its work. It stays, with `conversation_kept` and the reason, for:

- a change, or a new file Git does not ignore;
- a commit no branch holds, on `HEAD` or only in its reflog;
- a rebase, merge, cherry-pick, revert, or bisect in progress, or a ref only the worktree has;
- an ignored file that nothing writes again, such as `.env`. Files under `node_modules`, `target`, `dist`, `build`, `coverage`, or `.turbo`, `*.tsbuildinfo`, generated Tauri files, Lervo's own state, and settings that hold only Lervo's hook are written again;
- anything that could not be checked.

No remote is asked. Local commits stay on their branch; a `lervo/…` branch is deleted only when the default branch holds it.

Every closed and every kept conversation is in the report ([conversation cleanup](../../execution/operating-attention/report-contract.md#conversation-cleanup)).

## Where work goes

When a conversation is removed, or an agent is retired, its records move in one write by the rules: to whoever asked, or to the owner when that one is gone too. Whoever is gone is given nothing until the owner writes to it.

The worktree or the agent goes first. If the records then cannot be written, twice in a row, the command fails with `work_not_handed_on`; the work waits in the owner's list, and running the command again retries. A repository whose records are not on has none to move.
