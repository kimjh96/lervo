<!-- lervo-release package="@lervo/cli" version="0.72.0" schema="1" -->

## What's changed

- A conversation an agent starts from another is its sub-conversation: reports to the agent that started it go up to the parent, answers come back down, and its lead closes it with lervo workspace done.
- Let CAS retention resolve SQL report lookups in bulk, bounded by time per slice, and keep them across passes
- Store each repository knowledge capture that matches its baseline only once, and read stage inputs that name their baseline and large stage data by digest, so a later release can stop copying them into every stage record
- The session host command list orders workspace done with the CLI usage catalog, as its contract test requires.
