<!-- lervo-release package="@lervo/cli" version="0.102.5" schema="1" -->

## What's changed

- A knowledge query on a repository unchanged since the last query reuses the corpus that query prepared, after checking every file stamp, listing, and stored-knowledge read it came from, instead of reading every shard, publication, and unit again.
- A knowledge query reads only the newest execution window members it can use, so its cost no longer grows with the larger window the knowledge worker keeps.
- A knowledge query that gives up stops listing the concept registry's shard directories instead of finishing the listing first.
- A knowledge query with no claims or relations skips the impact pass over every scanned unit
- A knowledge query's unit extraction lets its deadline fire and stops on abort every 32 sources instead of running to the end
- A new process reads the plan ledger from the kept work ledger fold, a work move no longer reads it under the write lock, and a hook reads it only up to its deadline, leaving plan anchors unknown until a later hook reads on.
- A work room look now loads each conversation once, not once for each call. Calls held behind a running turn stay due, so each look reloaded their conversations and took about 11 seconds while other calls waited behind it.
- lervo knowledge query lists and stats each directory's entries concurrently and records them in sorted order, so its walk waits less under load and its sources and failures stay the same.
- Name the session and conversation of each turn a rule-violation notice quotes, so the turn is traced after its transcript is gone.
- Served hooks in a linked worktree reuse its Git coordinates while the worktree's .git file, commondir, configuration, and HEAD validity are unchanged, instead of spawning git twice per call.
- Stamp every knowledge resident log line with its time, process id and CLI version
