<!-- lervo-release package="@lervo/cli" version="0.75.3" schema="1" -->

## What's changed

- A decoder the interface opens with room deliveries, also one opened again after the resident core restarts, is answered once its conversation is read, at most 2 seconds later, so a turn that ends at once still reaches the agents it mentions.
- A delivered turn a resident core claimed stays open until its routing is written, so another process routes it when the first one ends; a turn cut off by its session's exit is never routed, and the waiting agent is told once.
- A directory the repository does not list as a worktree fails a turn or join with workspace_worktree_foreign instead of reading as gone, and a room routing state file that cannot be read is set aside; lervo application attention shows both.
- A mention or an answer for an agent with several sessions in one conversation goes to the session that works now, not to the one its newest launch record names.
- A path holds another conversation's write only while the holder's own worktree has an uncommitted change on it that main lacks, and a refusal names that worktree. A turn that ended unchecked is checked again by Lervo, which resumes the agent.
- A turn that asks another agent first reaches each waiting agent once as progress; the owner's turn the interface could not check for mentions reaches the agents it mentions when the lead's turn ends; and a decoder that opens again without its session keeps it.
- Accept the decoder of the run that ended in the session host's exit report and advertise session.decoder
- room.join continues the agent's session that runs, else the one that worked last, advertised as room.running; a running session is never replaced, even when its worktree cannot be found; and a session's worktree is found whatever branch it has checked out.
- The resident core keeps serving when a write to its standard output or standard error fails because the session host has ended, so it still records the turn usage and room routing it holds before it exits.
- The resident core tells the ADE's session host which list changed when a conversation, an agent, or a role changes outside the app, through the core link's changes.watch request and core.changed message.
