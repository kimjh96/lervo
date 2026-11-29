# ADR-0671: Restore a removed workspace as a new one

Status: `accepted`
Decision date: 2026-11-29
Amends: [Lervo ADE sessions](../../../specifications/execution/product-surfaces/ade-sessions.md) ("Retiring a workspace"), [Lervo ADE core link](../../../specifications/execution/product-surfaces/ade-core-link.md) (application commands)
Related: [ADR-0632](0632-build-the-ade-as-the-platform-where-the-core-works.md), [ADR-0642](0642-improve-the-ade-in-daily-use.md)

## Context

When the owner removes a workspace with its changes, retiring keeps one commit of them under `refs/lervo/retired-changes/<workspace ID>`, parented on the workspace's last commit, for up to 14 days and among the newest 10. Getting them back meant copying a `git worktree add --detach` command from the start screen and running it in a terminal. The result was a detached checkout with no branch, no workstream, and no session, which the ADE did not list.

Eren, who builds the ADE's restore button, and Noel, who builds the core, agreed on 2026-11-29 on a core command that the button can call.

## Decision

- **`workspace.restore` opens a new workspace.** It takes `workspaceId`, a retired workspace's ID. `lervo workspace restore --workspace <id>` does the same from the terminal.
  - The new workspace has its own path, branch, workstream, conversation, and session. Reusing the old path would add a failure for "the original path is in use", and reusing the old session would resume a conversation that described a worktree that no longer exists.
  - The branch starts at the kept commit's parent, the old branch's last commit, so the kept changes apply to the commit they were made on. It does not start at the upstream tip, and it replays no knowledge commits.
  - The kept tree comes back as uncommitted changes, with the index at the branch's commit, so the worktree looks as it did when it was removed. Lervo's own state is left out, as the copy left it out.
  - The new conversation takes the old one's provider, mode, participants, and `questions` choice. Its title is the owner's title, or else the old branch's words. Its first turn tells the agent what it restores.
- **The result is `workspace.start`'s plus `restoredFrom`.** The core answers with the launch, as it does for `workspace.start`. The stored launch record keeps its format and does not name the retired workspace.
- **The kept ref stays.** Restoring deletes nothing. The existing bounds prune the ref, so the same changes can be restored again until then.
- **The contract and its handler ship together.** `workspace.restore` joins `applicationCommandNames`, so `workspace.list` advertises it, in the same change as the handler. A core never advertises the command without answering it. A core without the handler answers `command_unsupported` and starts nothing.

## State, events, privacy, and failure meaning

- **Command.** `workspace.restore`, input `{workspaceId}`, result `WorkspaceRestoreResult`: `workspace.start`'s result properties with `restoredFrom` required. The session host forwards it as it forwards any advertised command, with the same 120-second deadline.
- **State.** None new. The new workspace writes the launch record, workstream, and hosted session events that a start writes. The kept ref is read, never written.
- **Events.** None new. The start records `application.workspace.started` and `terminal.session.launch_prepared` as usual.
- **Privacy.** The result holds identifiers and the branch name, as a start's does. The first turn names the retired workspace's ID and branch, which the repository already shows.
- **Failure meaning.** Each failure changes nothing, or rolls back what it created:
  - `workspace_not_found`: no launch record or registered repository names the workspace, or the ID is invalid.
  - `workspace_not_retired`: the workspace's worktree still exists.
  - `retired_changes_missing`: no ref holds its changes, as after pruning.
  - `retired_changes_unreadable`: the ref is not a commit, or the commit's parent is gone.
  - `git_failed`, with the step as `stage`: `workspace` when the worktree and branch could not be created, `changes` when the kept tree could not be put back. `changes` joins the stage values of `core.failed`. The start's rollback removes the new worktree and branch.
  - A later stage fails with `workspace_start_failed` and its stage, as a start does.

## Consequences

- The ADE can offer restore from the removed-workspace notice instead of a Git command to copy.
- A restored conversation starts at the top level, even when the removed one was a sub-conversation, because its parent may be gone too.
- A participant who has since left the team fails the restore with the participant check's own code. Restoring with a different team is left to a later request.
