<!-- lervo-release package="@lervo/cli" version="0.108.1" schema="1" -->

## What's changed

- A background knowledge cycle that gave way to an upgrade or another repository now runs again after 60 seconds, instead of waiting until the repository changes.
- A handed program whose end its runner could not write now ends its wait about 10 seconds later, also in a repository where nothing else changes.
- After a compaction, a session gets the rules for the files its last writing turn changed, before its next write.
- Background knowledge maintenance starts with convergence after a turn that never reached it, and the status shows when convergence was really last observed
- Every session now receives in full, at its start, each owner rule its own words are judged by, also when the rule names particular acts.
- More failures now start with their fixed code, such as an unknown owner rule or learned skill, a memory that was not kept, and a wrong knowledge convergence, knowledge worker or migrate line, which then shows its own usage.
- Name the command that updates an old terminal hook, and tell a session about old hooks in linked worktrees before it asks.
- Recording what a turn did no longer checks the whole stored history for private text again; it checks only the records that turn added or changed.
- Refusals of a repository whose event writer is too old keep their words, and the version each one names now comes from the event contract
- Two overlapping lervo init runs in a folder without .lervo no longer remove each other's files. The run that loses takes back only what it wrote and ends with plan_stale.
