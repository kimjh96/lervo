<!-- lervo-release package="@lervo/cli" version="0.75.0" schema="1" -->

## What's changed

- Add lervo repository node move-history plan, apply, and restore, which carry a registered Node's event history into another checkout of its project and move the Node there in one guarded transition.
- An owner rule the document layout refuses on capacity waits for the layout to change, or an hour, instead of being retried with a full event-store read on every resident cycle.
- Committed changes no longer block other conversations: only uncommitted work holds a path, and each turn's end releases what it no longer edits. Read event schema 18 for that narrowing; writers wait for 18.
- Keep a conversation worktree's workstream when it switches branches, and explain a missing workstream in the update refusal.
- Name every resident Lervo process that keeps running an older CLI than the installed one, with both versions, in lervo upgrade and lervo application attention, without ever stopping it.
- Owner rules fit up to the 64 that context delivers in docs/instructions/generated/, instead of being refused at the 32-document limit for authored folders.
- Read sed -i '' and repeated -e scripts, perl -i code, and here-document bodies correctly when claiming a shell command's paths, and name the words read as paths in a refusal.
- room.join without a turn only resumes and refuses with room_resume_unavailable when the agent has nothing to resume, and workspace.list names a sub-conversation's ancestors in ancestorWorkspaceIds
- Show a held repository's block reasons and time from the follower's last pass that ran it, or no recorded pass.
- Write a role changed in a linked worktree to the main checkout, and keep listing the team when one agent's role does not resolve.
