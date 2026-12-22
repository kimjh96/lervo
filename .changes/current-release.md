<!-- lervo-release package="@lervo/cli" version="0.105.3" schema="1" -->

## What's changed

- A turn's end no longer waits for a whole look at the work records: a look runs in parts, one repository's waits or calls at a time, and an end asks for a look instead of running one. The core log says how long each end took to save.
- Count a selected canonical source as read when a tool call's output showed a run of its lines, so turns that read canon through shell commands are judged instead of unknown
- Each time Lervo starts, it closes worktrees no agent works in any more: a member's older one in the same conversation, and one whose launch record is gone. A command brings each back for 30 days.
- Record the tokens of each owner-rule judgment call, and show them per agent and turn in the daily rule report beside the agent's own tokens.
