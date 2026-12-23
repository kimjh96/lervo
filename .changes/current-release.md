<!-- lervo-release package="@lervo/cli" version="0.105.10" schema="1" -->

## What's changed

- A turn that edits another worktree and comes back now has that change counted and its documents checked, or the reason it could not be told is kept.
- Background knowledge cleanup no longer rolls back every batch that rewrites AGENTS.md: the instruction bridge record is updated in the same change
- Document freshness applies cross-checked edits in the knowledge store view while convergence work is queued, including edits to user-owned documents.
- Tell agents that a program a finished command left running ends with it, and how to keep one running
