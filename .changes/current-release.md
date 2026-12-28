<!-- lervo-release package="@lervo/cli" version="0.109.0" schema="1" -->

## What's changed

- A background knowledge cycle that an upgrade interrupts during convergence still reports where convergence stands, with unknown debt shown as unknown.
- A background task that ended after the core started again no longer stays shown as running, which also kept its session from resting and from taking current settings
- A checkout whose store has no history of its workstream, as after `lervo repository node move-history`, now records its workstream file as the first history, so turns there are recorded to the end again. The file is not changed.
- A learned-skill draft that today's private-text check refuses is dropped at once: it is never written as a skill, and it no longer makes a knowledge cycle lose the rest of its practice state.
- A lervo init that fails on the disk leaves a published .lervo in place and keeps its own reason
- A lesson that a question about several lessons says contradicts an owner rule is asked about alone first, and is withheld only when that answer agrees
- A new owner rule about one point of an older rule now replaces only that point. The rest of the older rule stays in force, and sessions are told which sentences the new rule takes the place of.
- A refused --from finds the owner's message a near record came from also when much was written since or its kept words name no agent. It says the owner wrote again only when a kept message shows it.
- A repository capture that finds nothing changed no longer rewrites its multi-megabyte stat cache, so prompts and Stops in an unchanged checkout write nothing to it.
- A result or answer reaches the running turn at once however long the owner's words with it are, and lervo work list <item-id> shows the rest
- After a context is compacted, the session gets back the owner rules for the kinds of action it already took, so its next commit, push, or handover is not refused once more to show them.
- Background knowledge maintenance no longer looks at a repository twice because a file's times moved while its content stayed the same.
- Background knowledge work takes its lock again in a repository on a disk that cannot make hard links, such as exFAT.
- Before a compaction, an agent's hosted Claude session is asked to say each thing once in its summary, so the first request afterwards writes fewer tokens. In 20 replayed sessions summaries were 17% shorter with no measured loss.
- Check document links, back-links, and the documents that govern a file by reading only what changed since the last look, and keep the three answers in one store so none stays behind after a failed save
- Decision records are compared beside the knowledge cycles, so an undeclared difference from an older record reaches its author sooner, and a commit asks only about its own decisions.
- Give the titles of the rules for every reply once after the tool calls an agent makes together, instead of once per call. A session on older hook settings or on a provider without that hook keeps them on each call.
- Hold a command that may commit until the session has the full owner rules for the files its earlier shell commands wrote
- Knowledge lint no longer reuses or keeps Git histories while GIT_REPLACE_REF_BASE names replacement refs.
- Knowledge maintenance goes on a minute after a turn that only prepared stale documents, instead of resting until the repository changes.
- Leave files alone when a knowledge effect fails before its writes stay, so that another process's identical result is kept, and keep a backup that alone holds a file's earlier content
- lervo agent memory report now counts a repeated correction when the same mistake returns, not when the same file is corrected again. With --judge it asks the provider's strong model about corrections that have no verdict yet.
- lervo knowledge lint reads the repository once and keeps its file readings and Git histories, so the next lint reads again only what changed.
- Look for a told break of committed text on its own branch after the checkout has moved to another one, so a correction made there is counted and an answer about it is reviewed.
- Make a tool hook look at a checkout through Lervo's own copy of its Git index, and record each hook step by how many other hooks ran beside it.
- Name a linked worktree whose hooks a cut-off upgrade left stale or blocked, with the command that repairs it.
- Print the usage after the code for a wrong command line that used to fail on the missing repository, conversation, or agent first
- Report the same failure code for lervo knowledge proposal in text and under --json, and refuse arguments that plan list, knowledge store, and work list do not take
- Repository health reads only the documents written since its last look at the document links, instead of every document, and says why when it could not keep what it read.
- Stop asking about documents an agent already confirmed while the document and what its confirmation named stay the same.
- The background check of agents' lessons against owner rules asks about a lesson when an agent reads it, not about every old or resting one, and looks at a new lesson within about a minute
- The core tells the app when a running session's provider started from settings no launch writes any more, and prepares its next start, so a session that never rests also takes current settings such as the compaction window
- The messages a refused --from lists claim only what Lervo could read: the newest one of a time is not said to be what the work came from, and nothing is said to be not kept when a kept message did not read.
- Work given with --from none first shows the owner's messages near it, including the message that a near record's parent or reviewed record comes from. None is taken only for the list that was shown.
