<!-- lervo-release package="@lervo/cli" version="0.105.19" schema="1" -->

## What's changed

- Continue the session that took over from the one that worked last, before its first turn, and note a removed session directory whose transcript was already gone.
- Keep the newest words and time when the owner states a rule in force again, and refuse a correction of that rule from the older words.
- Record which provider, models, and CLI version proposed and checked each new owner rule scope, and show them in lervo knowledge rules show.
