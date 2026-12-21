<!-- lervo-release package="@lervo/cli" version="0.105.0" schema="1" -->

## What's changed

- A checkout the knowledge host resident could not open, activate, or start is held with reason resident_start_failed and its failure code, instead of being listed as served or left out of host status.
- A confirmed break of any owner rule, from a tool call's line check, a Stop, or a later judgment, denies the session's next tool call once with the rule and the words; the same call runs next, and lervo knowledge rules violations lists each send-back and what followed.
- A Git hook gate whose decision the knowledge store refused to record keeps the check in the checkout, and the next Lervo call there records it as decided instead of leaving no trace.
- A join, the conversation list, and naming a session's agent no longer pick a session that a rotated session already continues when an older Lervo left both launch records.
- A Lervo that finds its repository's history moved to a newer event schema refuses to write with event_writer_schema_newer, naming both versions, instead of reporting the event writer coordinate as damaged.
- A run wait's runner no longer loads the whole CLI: the entry runs it before the CLI loads, and it writes the wait's end through a short lervo work wait-end, so 30 waits at once take 480 MiB instead of 3,235 MiB.
- A turn end the core could not record now passes the failure's fixed code, such as event_writer_coordinate_invalid, with its notice.
- A turn's end no longer waits behind looks at the work records that had not begun: such a look moves once behind the steps queued after it and reads their changes, so an end waits behind one look at most and steps that keep coming do not hold the look back
- A workspace start whose workstream stage fails now waits for its snapshot warm-up before it removes the worktree and answers, so a failed start no longer writes the repository's cache after it returns
- At Stop, a shell command that may write a path or an unmarked file write leaves a point where that path may have been written, so a rule read after it and before the proven edit is unknown, not read in time.
- At Stop, a shell command that may write is a point where any path may have been written, not only the words it names, so a rule read after prettier --write . and before the edit is unknown, not read in time.
- Every unsaved-work notice now passes the failure's fixed code when it carries one: a message left on disk that the next core cannot record, and owner words that cannot be kept for their rules, also log why each time.
- Hold a shell statement Lervo does not model as a possible write until the session holds the owner rules for editing, without counting its paths as written.
- Hook times split the server's part into the wait before a hook ran and the hook's run, and stop counting the wait for warming as the client's part.
- Kept gate checks set aside as unrecordable are told at every Lervo call until the file is removed, and a replay that fails for both gate markers says both, so neither notice is lost.
- Lervo's Git hooks show what a gate that answered printed, such as the documents a commit makes suspect or a gate's crash, and drop only a gate the hook gave up on at its deadline.
- Read a turn's file steps over its whole transcript stretch in 1 MiB chunks, so turns longer than 1 MiB no longer report loaded and governance reads as unknown (transcript_truncated).
- Record every knowledge query run as knowledge.query.answered, and record which selected sources a terminal turn read through its provider's own read tool, or why that is unknown, from event schema 28.
- Record why an action check let its action run unchecked, and finish a check that missed its deadline: Git hooks hand the gate a claim link, the gate records its late result, and event schema 29 carries the cause, check ID, and late outcome.
- Stop finds changed code no canonical document names, and the next turn asks its author to name it in the canon whose rule it carries out; repository health shows the named share
- The terminal hook loads only the schema validators it uses from hashed members beside it, so hooks start faster and use less memory, and its size bound is 8 MiB again.
- Turn governance counts only the canon a turn selected, and counts turns that changed canon-named paths without a query apart.
