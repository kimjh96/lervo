<!-- lervo-release package="@lervo/ade" version="0.20.1" schema="1" -->

Needs the Lervo CLI 0.72.0 or later.

## What's changed

- A conversation list that starts the move to a newly installed Lervo waits at most 2 seconds for it, instead of up to 2 minutes when the new Lervo never answers
- A retry's wait reads as 33s, and in the opened list of working agents each agent's new state crossfades in place instead of swapping at once
- Every end of an agent's session, not only Stop, ends the programs the agent started with it, and the conversation says when something it cannot end may still run
- Lervo offers to restart the session host only when the session host itself changed, not for every new ADE version, so working agents are not stopped for an update that leaves it as it was
- The Lervo updated notice turns amber while its Restart would stop agents' turns that run now, and its detail says how many stop, or that nothing does
