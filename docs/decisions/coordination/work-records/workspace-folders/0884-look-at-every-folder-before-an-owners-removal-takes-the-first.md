# ADR-0884: Look at every folder before an owner's removal takes the first

Status: `accepted`
Decision date: 2026-12-22
Amends: [ADR-0867](../0867-look-at-a-worktree-its-owner-removes-as-at-a-finished-one.md), [Lervo ADE sessions](../../../../specifications/execution/product-surfaces/ade-sessions.md) ("Retiring a workspace")
Related: [ADR-0661](../../conversations/agent-organization/0661-let-every-member-of-a-conversation-work-in-it-from-its-own-worktree.md), [ADR-0700](../0700-call-agents-only-when-work-changes.md)

## Context

A conversation's agents can each have a worktree. The owner's removal looked at one worktree, removed it, and only then looked at the next, with the conversation's own last. A refusal by a later one came after earlier ones had gone, and its text said that nothing was removed. The close of a finished conversation already looked at all of them first.

A worktree made before the workspaces home setting changed does not stand where Lervo makes one now. Lervo leaves such a folder, because it cannot tell it from one somebody else made. When no record named the folder, the result said only that there was no worktree.

A review of pull request #2014 reproduced both.

## Decision

1. **Look at all, then remove.** With members, the owner's removal looks at every worktree before the first goes, in the order and with the code the close uses. Each is looked at again right before it goes. A conversation with one worktree is looked at once.
2. **A late stop says what went.** Something can still change between the looks. The removal then fails with `workspace_partly_removed`, which lists the folders that went and carries the code and text of what stopped it. Trying again is safe.
3. **A folder that stays is named.** The result's `leftWorktrees` lists each registered folder on disk that has the branch checked out or bears the name Lervo gives the branch's folder, and stands where Lervo makes none. Lervo does not remove it.
4. **The folders that stay can be read again.** `workspace.left` answers the same list for the conversation and its members and changes nothing. A removal that could not hand its work on, one that stopped part way, and one whose answer was lost all name no folder over the core link. One read serves all three, also once the workspace has left the list.

   Rejected: folders in the failure, which a lost answer never delivers; and asking `workspace.retire` again, which after a partial removal would try to remove more.

5. **What could not be read is a failure, never an empty answer.** A review of pull request #2032 found `workspace.left` answering an empty list while both folders stood there.
   - When Git cannot list the repository's worktrees, or a folder at one of these paths cannot be read, `workspace.left` and the removal fail with `worktrees_unreadable`. Only a folder that is not there is left out. The removal reads this before anything goes: until this change, a repository Git could not read made it take the worktree for gone and list the conversation as removed.
   - Launch records leave one by one at the bound of 256, so a member's can go while the conversation's stays. The records that stay are then marked `membersForgotten`, and every later record of the conversation takes the mark over. `workspace.left` fails with `workspace_members_unknown`, whose details name the folders it did find.

   Rejected: the eviction notes (ADR-0678), of which only the newest 32 stay and which name no removed conversation; and a list with a flag for "not all", which a caller that ignores the flag shows as complete.

## Consequences

- A removal with members takes one more look at each worktree.
- A folder whose name and branch both changed is not found, so it is not named.
- The close of a finished conversation returns `leftWorktrees` too, but its report does not list them. The ADE names them under the start card after any removal, until the person dismisses them. When it cannot read them, it says that this is unknown.
- `workspace.left` finds a removed workspace while its launch records are kept. After that it fails with `workspace_not_found`, and what was left is unknown.
- A conversation whose repository folder is gone or unreadable cannot be removed until Git reads it again.
- A member's record that left before this change left no mark, so its folder is still not named.
- `workspace.retire` does not say that a member is forgotten. `workspace.left` does.
- Views that list conversations still show none of a repository's worktrees when Git cannot read it.
