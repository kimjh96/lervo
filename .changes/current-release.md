<!-- lervo-release package="@lervo/cli" version="0.102.8" schema="1" -->

## What's changed

- A suspended agent's turn end no longer holds its Stop or wakes it with Lervo's turn: the resident checks its unchecked work every 5 minutes until the agent is resumed, then tells it what remains, and the wait outlives the usual hour and a resident restart (pli_d1aae995)
- A turn end no longer holds a clean worktree as unchecked when the claim after its listing fails, such as a suspended agent's, and the resident no longer wakes that agent about it.
- Each work look logs the time of each of its steps and of its slowest repository, and Git's answer that main does not hold a commit is kept while main's tip and history stay, so a look no longer asks it again.
