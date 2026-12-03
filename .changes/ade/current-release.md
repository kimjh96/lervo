<!-- lervo-release package="@lervo/ade" version="0.21.0" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A conversation list that starts the move to a newly installed Lervo waits at most 2 seconds for it, instead of up to 2 minutes when the new Lervo never answers
- A mention with a Korean particle written right after the teammate's name now shows as a mention pill, as the core reads it
- A mention's popover stays inside the window near its right and bottom edges, and the restart notice counts only the turns of listed conversations
- A retry's wait reads as 33s, and in the opened list of working agents each agent's new state crossfades in place instead of swapping at once
- Every end of an agent's session, not only Stop, ends the programs the agent started with it, and the conversation says when something it cannot end may still run
- Lervo offers to restart the session host only when the session host itself changed, not for every new ADE version, so working agents are not stopped for an update that leaves it as it was
- Pressing a backed `@Name` in an agent's message opens the work it went with: who gave it to whom, what it was, its finishing condition, and how it stands now
- Running lervo agent instructions add, list, or retire shows as a quiet line in the conversation
- The Lervo updated notice turns amber while its Restart would stop agents' turns that run now, and its detail says how many stop, or that nothing does
