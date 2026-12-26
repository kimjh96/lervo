<!-- lervo-release package="@lervo/cli" version="0.106.4" schema="1" -->

## What's changed

- A look at the work records reads only the repositories where something may have moved since the last look, and work_look says how many rested.
- Background knowledge work no longer holds up other repositories on a slow Git while it only decides whether to continue
- Bound how long one knowledge cycle holds the host's slot while other repositories wait
- Count the commits of a turn that another core process called, and say so when nobody saw it begin
- Count tool hook times by host load and by the hooks held beside them, and show both in lervo terminal hook-times
- Knowledge cycles no longer stop on an AGENTS.md that Lervo generated in another checkout or that a person edited; such a file belongs to the repository and keeps its bytes.
- Knowledge queries search a stored inverted index instead of rebuilding one from every document on each run.
- lervo application attention reads only the events of convergence stages that have waited, and leftover stage assignments of ended obligations are cancelled.
- Let a provider call in flight end while another repository waits for the knowledge cycle slot
- Let lervo knowledge rules derive decide an owner rule's scope again after Lervo took it back; a scope the owner took back stays.
- Name decisions left proposed when one command commits and pushes to the default branch.
- Print the rules for the files a turn wrote at the start that emptied its context, before the next write
- Read a repository's sources before taking the event store's write lock, so other writers no longer wait for that reading
- Read each commit's document history once in a knowledge cycle, and ask only new commits about paths agent memory never found on the base branch, so background knowledge work finishes sooner.
- Read each session, room start, and offered call once per look at the work records, and log what deciding the calls waited for
- Start no agent turn while the Mac is critically short of memory, and say which turns wait and why.
