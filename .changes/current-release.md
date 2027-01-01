<!-- lervo-release package="@lervo/cli" version="0.111.15" schema="1" -->

## What's changed

- A knowledge query after stored knowledge or the document layout changed judges its concepts again from the scan it kept, and no longer scans the whole repository. A first query that read a file just written keeps its work too, so the next one follows it.
- After an edit of code alone, Lervo keeps the recorded inspection of a repository's knowledge instead of running it again.
- Ask whether a document is stale also when a file it names changed too much for one question: Lervo reads the changed lines nearest to what the document says and keeps open what rests on a line it did not read.
- Document upkeep goes on to its work after it applied a layout plan, writes no plan an agent declined, and shows an old count of waiting documents as the last count.
- Hooks keep what each session was given and what is sent back to it in two small databases that stay open, so macOS reports far fewer file changes.
- Lervo's background services start again however their process ended, and one agent is told when one stays off.
- The check of what an agent's memory rests on looks up only the work records the memory names, so a pass no longer reads every record while the knowledge service waits.
- The process that serves hooks keeps the daily log of judgment calls open, so each line no longer causes a file event of its own
- The processes that serve hooks keep the knowledge stores they use open, and an open event store keeps the pipes it pings, so recording a delivery makes fewer file events on macOS.
- Tidying build output no longer skips what was installed in a repository because one of its worktrees was removed during the pass
