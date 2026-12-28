<!-- lervo-release package="@lervo/cli" version="0.108.1" schema="1" -->

## What's changed

- A handed program whose end its runner could not write now ends its wait about 10 seconds later, also in a repository where nothing else changes.
- Name the command that updates an old terminal hook, and tell a session about old hooks in linked worktrees before it asks.
- Refusals of a repository whose event writer is too old keep their words, and the version each one names now comes from the event contract
- Two overlapping lervo init runs in a folder without .lervo no longer remove each other's files. The run that loses takes back only what it wrote and ends with plan_stale.
