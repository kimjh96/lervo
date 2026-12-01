<!-- lervo-release package="@lervo/cli" version="0.78.1" schema="1" -->

## What's changed

- A newly hired agent's first mention starts its session instead of resuming one Claude Code never had, which failed every turn while it showed as working; opening such a conversation waits for the first message
- Knowledge: add an anchor check, not yet called, that tells whether a pull request head, plan item, tag, or file is current, moved, or closed.
- Rooms: only the turn that a sub-conversation's report started answers it below; a new request to the reporter stays in the conversation where it was asked.
