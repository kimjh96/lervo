<!-- lervo-release package="@lervo/cli" version="0.105.19" schema="1" -->

## What's changed

- A save someone makes while a Lervo command changes the same files now stays when that command fails and undoes itself, and the error names the file
- Continue the session that took over from the one that worked last, before its first turn, and note a removed session directory whose transcript was already gone.
- Keep each repository's work ledger fold before a new release runs, so turn ends no longer wait for the core to fold its history after an install
- Keep the host knowledge resident running while every checkout is held or none is registered, so a repaired checkout is picked up again
- Keep the newest words and time when the owner states a rule in force again, and refuse a correction of that rule from the older words.
- lervo state restore names a save that a cut-off undo still holds, with its page, and lervo state reset refuses to move such a save away.
- Lervo tells the start of background knowledge upkeep once even when the run that started it was cut, and an upgrade plan names registered projects whose folder is away.
- Record which provider, models, and CLI version proposed and checked each new owner rule scope, and show them in lervo knowledge rules show.
- Send an owner rule again when a relaunched session's system prompt no longer carries it, and stop counting that rule as held
- Stop promising background classification for an AI provider that the last detection no longer finds
- Stop telling an agent to keep an owner rule that ended: its earlier breaks leave the prompt and the attention report, and stay in the judgment record
- Words that say an owner rule again in other words keep their time on the rule they name, once the check agrees, so older words can no longer correct that rule.
