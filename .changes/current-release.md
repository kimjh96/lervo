<!-- lervo-release package="@lervo/cli" version="0.100.1" schema="1" -->

## What's changed

- lervo knowledge ack now refuses an --applied rule that is superseded or retired at the acknowledged version, naming it with its state and recording nothing; active and dormant rules still acknowledge.
- lervo knowledge ack refuses an --applied rule that is not in the acknowledged rule set, names it, and records nothing
- Plain-text command failures now print their fixed code before the message, as --json output already does.
- The resident core reads a session's transcript back from the time a work record changed instead of from its first line, so turn ends no longer wait behind multi-gigabyte reads and an agent's `@Name` gets its work popover again
