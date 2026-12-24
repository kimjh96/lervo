<!-- lervo-release package="@lervo/cli" version="0.105.13" schema="1" -->

## What's changed

- After a cd Lervo cannot read, and inside a subshell's own cd, a relative path is no longer taken for the working directory's file and refused as another agent's
- Clear build output in resting agent worktrees when a place has rested, at most once an hour, instead of up to 6 hours late.
- Every count of confirmed owner-rule violations, also in the daily rule report, now says that how often a confirmation of that rule is wrong is unknown, and how many of a sample read again were wrong or could not be told.
- Every text that tells an agent to send work back or drop it with lervo work return or lervo work drop now names the record, so the shown command is no longer refused.
- Knowledge status and the health section now show the end of what a failed verification command printed, so the cause of a stop is visible next to its next step.
- Look again an hour after a pass over resting build output failed, instead of waiting for the next session to end.
- Refuse a lervo work done that names neither its work nor what came of it, so typing it to read its usage closes nothing.
- Stop knowledge maintenance from failing every cycle in a repository whose Git ignores CLAUDE.md: Lervo keeps no instruction bridge there and removes the record it left.
