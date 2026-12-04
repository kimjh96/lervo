<!-- lervo-release package="@lervo/cli" version="0.84.0" schema="1" -->

## What's changed

- A person's decline of a knowledge publication now holds after its commits are replayed and pruned, because the pull request record keeps each commit's patch id
- A turn whose last message names an agent with @ but gave that agent no work on a record is sent back once at Stop, to hand the work over with lervo work assign, ask, or return, or to remove the @.
- Add lervo knowledge store status --plan <plan-id> --backup and lervo knowledge rules restore <rule-id> --text-from-backup <plan-id>, the store-side undo of a knowledge store move.
- An owner rule's quoted words are found when they are one sentence of a message that starts with team agents' `@names`, or differ only in spacing or line breaks.
- Carry the answering turn's words with a work answer that waits for a busy asker.
- Dismissing or reopening a held capture while a capture cycle runs is no longer undone by the cycle, and a reopened item keeps when it was first captured.
- Hold a rule scope proposal whose check could not run, so the next resident cycle checks it instead of proposing again; rules that need a check now finish.
- lervo agent memory with no action, or an unknown one, names every memory action and its usage, not record's alone.
- lervo init no longer hires a developer; a new project starts with no agents, and its first conversation offers a Product Owner.
- Lervo keeps a checkout's main at origin/main plus its own unpublished commits, holds its changes while main has commits of yours that origin lacks, and new workspaces no longer replay those commits
- lervo terminal declare no longer counts other agents' work merged to main during a turn as the turn's, so merging main no longer refuses the declaration, and a refusal names the mismatched files.
- Let flemo, shiflo, and plen plan their knowledge store move, and say a moved repository has no owner rules instead of calling the host empty.
- Let lervo upgrade read a structural concept up to the concept registry's 1 MiB bound, so a large index concept no longer blocks the knowledge stage.
- Let the agent that asked the owner withdraw its question, or close the work with a commit, from any of its conversations.
- Name a structural concept past 75% of the 1 MiB concept registry bound in lervo application attention, while it is still written and read.
- Owner-turn capture keeps queued owner messages while the store is too old for its events, so they wait for the upgrade instead of expiring.
- Owner-turn capture renews a queued owner message when an assessment is deferred, as it does when the budget is spent, so a deferral never lets one expire unassessed.
- Read each knowledge store object once on the pre-tool hook's path instead of twice.
- Record the failed stage and its cause on a work call that could not start its agent's session, so the owner's records say why instead of only workspace_start_failed.
- Record the work-record change count in each launch record, so a session's first read of its agent's other records compares no clock.
- Refuse to write a structural concept past the concept registry's 1 MiB bound, naming it, instead of leaving a file every reader refuses.
- Review held instruction captures once against the rules in force, and close those a stored rule covers or that only settle one piece of work with a named reason.
- Send a call at once to a session whose ended turn waits for its own background command, when the work records hold that wait.
- Stop context server processes from exiting after slow hooks: exit only when work a deadline abandoned still runs after a two-second drain, so hooks are no longer left without a server.
- Tell every session of an agent when somebody else drops, puts aside, stops, or gives it work in another conversation, and make lervo work ask --to owner a question record that work assigned --after it waits for.
