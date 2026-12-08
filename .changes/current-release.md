<!-- lervo-release package="@lervo/cli" version="0.95.0" schema="1" -->

## What's changed

- A denied call's reading hides a command when zsh evaluates a value again, as ${(e)x} or $~x, or makes its program, as =gh, {gh,pr}, or g?; reads every glob qualifier group in a word; and reads [ -f x ] as the program [.
- A denied call's reading treats another language's code that a shell expansion makes, such as python3 -c "$CODE", as code Lervo cannot see, and reads single-quoted code such as perl -e '$x=1' as written.
- A failed agent memory cycle or subject origin backfill is now kept as an agent_memory_step_failed item (cycle, origins) until it next runs through, instead of being dropped.
- A fresh process reads the knowledge store's ledger faster: each event's stored neighbours are read in the ledger page's own query instead of two queries per event.
- A run or time wait an agent hands Lervo answers the call its own last change made before it, so the agent is not woken as its turn ends; the wait's end calls it. Calls by others, calls that bring another agent's result, and calls after the wait are delivered as before.
- Call the owner's delegate once on each record the owner holds and did not stop, so no such record waits unseen.
- Check the names and the merge of a turn whose prompt opened no turn marker, such as one answered from the cached base, from the line of that prompt, instead of reading only its last message and never asking about its merge.
- Context-server hooks keep the knowledge store's fold and agent memory per store directory across opens, read the session's role without validating the team, and keep checkout coordinate reuse when Git editor or identity variables are set.
- Document freshness keeps a standing finding, its debt, and its revert hold across unrelated commits instead of paying to check it again, drops debt only when a complete cycle no longer reports the finding, and keeps it when a bound cut the observation short.
- Judge a held turn's correction again in the knowledge resident when its second Stop left it unchecked, and record the stretch that Stop read.
- lervo work done --problem now takes the reason as its value, and the call to each worker the verdict sends work back to carries that reason, apart from the reviewer's other words; a bare --problem is refused with work_usage.
- Let the product owner the owner hired take, send back, or drop work that waits for the owner, and say in each answer that it acted for the owner.
- Reactivate a dormant owner rule when the owner restates it in the same words from the same sources, instead of reading the statement as a retry that is already applied.
- Read a linked worktree's freshness status, attention, and acknowledgments from its main checkout's store view, and say debt was not observed before any cycle instead of debt 0.
- Read a repository without a coordination home as having no agents when listing them read-only, so the memory rise no longer fails there.
- Refuse a --learned lesson by paths alone whose directory's lesson is on other files, naming --learned-new-subject or --learned-subject, instead of replacing that lesson.
- Show a failed step of the knowledge resident's memory upkeep as an agent_memory_step_failed attention item until the step succeeds again, and keep later steps running after it.
- The merge hook lets a CLI release whose head already carries its v-tag merge behind main and opens no release merge window for it, so a release is tagged before it merges and never holds main
- The pre-tool hook refuses an agent's call that an owner rule's tool_call point denies: a GitHub review or comment, a pull request title that is not a Conventional Commits header, or a path under a named directory. The daily rule report counts each rule's refusals.
- The runner of a handed run wait arms its deadline through a port, so its tests fire the deadline only once the program has started; the deadline still ends the program's whole group as before.
- Wake an agent when a wait it handed Lervo ends, even while work under its record is still open.
