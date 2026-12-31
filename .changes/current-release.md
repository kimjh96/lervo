<!-- lervo-release package="@lervo/cli" version="0.111.10" schema="1" -->

## What's changed

- A knowledge inspection right after an edit keeps its scan, so the next one reads only what changed, and a scan with more than a tenth of its files changed is made in full.
- A lint and a knowledge inspection after an edit ask the kept scan only for the units that stored knowledge cites, instead of making every unit of the repository.
- A look at the work records asks once about every handed program and reads each project's team once, so it waits less on a busy Mac
- A recorded knowledge lifecycle is no longer shown as current after a commit, reset, or checkout moved HEAD, or after a file that knowledge reads and the repository revision leaves out changed.
- Background knowledge work waits up to 30 seconds while another Lervo process checks the provider CLIs, instead of putting its call off at once, and the host log says how many calls a cycle that gave way had put off and why
- Following a kept scan, an inspection and a lint read only the files that were added, removed, or renamed since, instead of scanning the repository in full.
- Go past a waiting process that does not take the free knowledge cycle slot, so one stuck or scratch process no longer stops knowledge upkeep of every repository, and show such a slot in the convergence status
- Inspect a repository without reading its execution events, lint it without them unless a claim cites one, and inspect again after a document was judged.
- Keep the stored answer of a prompt within what the provider shows whole
- Lervo's document clean-up keeps pace with your agents: it waits while 20 proposals nobody saw are open, and proposes no rewrite that changes no words.
- Make lervo knowledge lint judge only the documents that changed since the last lint for staleness, until the next commit.
- Name the first run's result when a verification suite is cancelled before its second run.
- Nothing changes for you: the folders that Lervo's own tests prepare once and copy now keep their folder permissions, and refuse content that names the place they were prepared in.
- On a busy Mac, the process that answers Lervo's hooks no longer waits behind builds and tests, so tool calls start sooner
- Record the knowledge lifecycle again in a repository whose generation manifest is larger than 512 KiB.
- Stop giving a session rules and lessons its context already holds: a long context keeps all its delivery marks, and hooks that run at once no longer undo each other's.
- Take a work result whose first approved commit had landed by an earlier merge, once another reviewer approved the rest.
- Tell a running turn the results that come back under the record it works on, such as a review that sends a commit back.
- The background document check goes on from what an earlier or cut check read, and its cost line names each step.
- When the event store cannot write, such as on a full disk, Lervo now says why instead of 'cannot rollback - no transaction is active'.
