<!-- lervo-release package="@lervo/cli" version="0.105.9" schema="1" -->

## What's changed

- Count what a turn that moves to another worktree changed in both checkouts, or keep why not, and stop a compaction from ending a running turn's record early.
- Knowledge queries no longer add English words from a fixed Korean word table; a query searches only the words, identifiers and paths it was given.
- Knowledge upkeep health stays visible while Lervo works on other repositories: the running resident reads the queue again each time it prepares health, and a resident that stopped still shows as unknown.
- Stop keeping a full copy of the event store before each writer activation, and remove the copy an earlier release left in the rollback point at the next lervo upgrade
- When Lervo cannot read the checkout right after a compaction, the next tool call still brings the owner rules for editing, and the rules for the files written follow at the next look.
