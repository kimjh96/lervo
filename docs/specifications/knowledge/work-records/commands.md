# Work commands

Status: `planned`
As of: 2026-12-02

An agent changes [work records](../work-records.md) with `lervo work` ([ADR-0700](../../../decisions/coordination/work-records/0700-call-agents-only-when-work-changes.md)). It says the rest in its message. Until the repository's event writer selects schema 22, a change is refused with `work_inactive`.

```text
lervo work list
lervo work assign --to <agent-id> --title <text> --done-when <text> [--after <item-id>]... [--reviews <item-id>] [--in <workspace-id>]
lervo work assign <item-id> --to <agent-id> [--in <workspace-id>]
lervo work done [<item-id>] [--commit <sha> [--branch <name>]] [--approve | --problem]
lervo work ask [<item-id>] [--to <agent-id|owner>]
lervo work return <item-id>
lervo work drop <item-id> [--aside]
```

Each also takes `--root <path>` and `--json`.

- **Who acts.** The agent and the conversation of the provider session the command runs in, as its hosted launch record names them. `LERVO_AGENT_ID` must name the same agent. Anything else is refused with `agent_not_caller`. Launch records that do not read are refused with `launch_records_unreadable`.
- **The turn.** Which record a turn is for comes from the ledger, by the session. Without `<item-id>`, `done` and `ask` mean that record.
- **`list`** shows only the caller's own: its move, what it waits for, what waits for the owner, and what it gave away.
- **`assign`** gives new work, or hands over the record it names. `--to` is an active teammate (`work_worker_unknown`). `--in` is another conversation of the project on this host (`work_conversation_unknown`); without it, the caller's own.
- **`ask`** without `--to` asks the next one above the caller.
- **`return`** answers a question, sends a result back, or takes up what waited for the owner.

## Commits

The rules trust the commit they are given, so the commands check it first.

- **`done --commit`** must name a commit of this repository (`work_commit_unknown`), and `--branch` a branch that holds it (`work_branch_without_commit`). An approval of a result that has a commit must name the commit.
- **`return`** takes no commit. A result counts as new only when its commit changes files, is no merge, was not given before, is not already held by an earlier result's commit, and does not have the files of one. What Git cannot read is not new.
- **`ask` and handing over** count as tried again with something new only when the worker's own worktree made a commit since. Its `HEAD` reflog says so, so a commit that came by a merge, a pull, or a checkout does not count, and neither does an amended message. The reflog keeps whole seconds, so a commit in the same second does not count either.
- **A record that changed while Git was asked** is read again, five times at most, and is then refused with `work_changed`.

## What a turn is shown

A terminal turn of an agent's session is shown the agent's own records in that conversation, six at most, and no line when there are none. Work that waits for other work says so. A turn the owner's message started is also shown what waits for the owner that the agent may take up again. Lervo's own messages start with `[Lervo room]`; any other prompt is the owner's.

A session that is no agent's is shown none. Records that cannot be read give one line with `work_unchecked`, never an empty list.
