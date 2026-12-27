<!-- lervo-release package="@lervo/cli" version="0.106.5" schema="1" -->

## What's changed

- A coordination record whose writer crashed can change again: its lock is taken over once its holder has ended, or reported with the holder and the next step.
- A finished document rewrite is reviewed by the next knowledge obligation instead of being dropped when another document changes.
- Ask a changed owner rule about up to twenty settled memory entries in one check call, so a rule change no longer costs one call for each entry.
- Correct the source note on who owns a root entrypoint that is not a regular file; behavior is unchanged
- Keep up to 256 owner messages waiting to be read for rules, and show how many left the full queue unread.
- Knowledge upkeep no longer fails in a project that has an owner rule or a skill but no committed AGENTS.md
- lervo knowledge query prepares only the files an edit changed and patches the kept corpus, so the query after an edit or a commit no longer scans and checks the whole repository again.
- Lervo reads the default event writer version in one place, so every writer that falls back to the default uses the same value.
- Look at the work records again within 30 seconds after a look that could not read them, so a call no longer waits for the next change.
- Recover a workforce lock a crash left, report one that cannot be judged with its next step, and keep a file lock its holder has when the same process asks again.
- Recover the coordination initialization lock and the organization lock after a crash, say who holds one that is left, and remove half-written workforce files on upgrade.
- When a check of a changed owner rule about several memory entries gives no answer, the next call asks about half as many, so one entry that keeps failing no longer puts off the others
