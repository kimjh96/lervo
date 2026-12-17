<!-- lervo-release package="@lervo/cli" version="0.101.0" schema="1" -->

## What's changed

- A read-back of a Claude transcript from a time no longer starts at a line written with an earlier time, such as a compaction's summary, so it keeps the agent messages written between that time and the compaction
- A tool answer ends with the owner rules for every reply by ID and title instead of in full; each prompt answer still carries them in full, which cuts the repeated rule text in agent transcripts.
- A turn end the work records hold past the core link's 10-second bound is no longer silent: its answer carries work_turn_late once per stretch in that conversation, and the core logs work_turn_late and work_turn_late_settled with how long the records took
- lervo knowledge ack now refuses an --applied rule that is superseded or retired at the acknowledged version, naming it with its state and recording nothing; active and dormant rules still acknowledge.
- lervo knowledge ack refuses an --applied rule that is not in the acknowledged rule set, names it, and records nothing
- Plain-text command failures now print their fixed code before the message, as --json output already does.
- Tell a running turn the calls that come for its agent at its next tool call, and count them as delivered when the turn ends.
- The resident core reads a session's transcript back from the time a work record changed instead of from its first line, so turn ends no longer wait behind multi-gigabyte reads and an agent's `@Name` gets its work popover again
