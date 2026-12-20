<!-- lervo-release package="@lervo/cli" version="0.105.0" schema="1" -->

## What's changed

- A confirmed break of any owner rule, from a tool call's line check, a Stop, or a later judgment, denies the session's next tool call once with the rule and the words; the same call runs next, and lervo knowledge rules violations lists each send-back and what followed.
- A Lervo that finds its repository's history moved to a newer event schema refuses to write with event_writer_schema_newer, naming both versions, instead of reporting the event writer coordinate as damaged.
- A workspace start whose workstream stage fails now waits for its snapshot warm-up before it removes the worktree and answers, so a failed start no longer writes the repository's cache after it returns
- Hold a shell statement Lervo does not model as a possible write until the session holds the owner rules for editing, without counting its paths as written.
- Hook times split the server's part into the wait before a hook ran and the hook's run, and stop counting the wait for warming as the client's part.
- Record every knowledge query run as knowledge.query.answered, and record which selected sources a terminal turn read through its provider's own read tool, or why that is unknown, from event schema 28.
- Stop finds changed code no canonical document names, and the next turn asks its author to name it in the canon whose rule it carries out; repository health shows the named share
