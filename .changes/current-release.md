<!-- lervo-release package="@lervo/cli" version="0.90.1" schema="1" -->

## What's changed

- Hold a turn once when a named next step is another agent's record that nothing in the turn changed for that agent
- Judge agent names in every message of a turn, mark the work_mentions line with turn, and log why a turn end could not be saved
- lervo work counts a merge an agent commits itself as new for what it wrote there, such as a resolved conflict, so a send-back that names it is no longer refused as not new.
- The knowledge resident judges turns their Stop left unchecked while other turns run, one call at a time outside the foreground share, and a turn with no transcript range reads as unjudged at once.
