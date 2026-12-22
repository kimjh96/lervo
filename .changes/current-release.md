<!-- lervo-release package="@lervo/cli" version="0.105.3" schema="1" -->

## What's changed

- A finished sub-conversation closes when only your answer is missing. Its questions and the work waiting on them continue with the same agent in the conversation above.
- A knowledge query records everything it reads even when one stored entry cannot be read
- A Stop hold now asks the agent to take the actions it names and end without more words, so the answer stays the last message instead of a short line written after the hold (ADR-0878).
- A turn's end no longer waits for a whole look at the work records: a look runs in parts, one repository's waits or calls at a time, and an end asks for a look instead of running one. The core log says how long each end took to save.
- Background knowledge maintenance has a provider call of its own in every worker turn, so owner-turn work such as agent memory checks no longer keeps document normalization and assessment waiting.
- Background knowledge maintenance no longer fails its assessment in a repository whose verification suite is not committed, such as one using Lervo's default knowledge suite
- Count a selected canonical source as read when a tool call's output showed a run of its lines, so turns that read canon through shell commands are judged instead of unknown
- Count only the paths a turn wrote itself in its governance check and context outcomes, so switching branches or merging older work no longer asks the next turn to name files it never changed
- Cut a learned summary in an agent's profile between characters, so an emoji at the 4,000-character bound no longer halves.
- Each time Lervo starts, it closes worktrees no agent works in any more: a member's older one in the same conversation, and one whose launch record is gone. A command brings each back for 30 days.
- Judge the title and done-when of the work records an agent wrote in its turn against the owner rules, whole, and send a break back at the next tool call without a new call per tool call
- Keep the work-ledger fold when a process first read the store through a read-only handle, so a writable folder no longer leaves a work_ledger_fold_unkept notice
- Knowledge convergence in a repository without AGENTS.md no longer fails with knowledge_reconciliation_conflict: migration creates AGENTS.md before the Claude bridge, and a template-seeded delegation keeps that root.
- Record the tokens of each owner-rule judgment call, and show them per agent and turn in the daily rule report beside the agent's own tokens.
- Remove only the worktree Lervo made when a conversation closes or is removed, and never a folder of your own that has its branch checked out.
- Start the next look when a handed wait's deadline passes while the core reads the records, so the wait no longer stays held with no timer
- The files a turn changed include those of a commit whose title mentions a fast-forward or ends in (start) or (finish)
- When an agent asks several questions about the same work, it now receives the answer to each of them, not only the last one.
- When Lervo is blocked past Git's time limit, it now reads the answer Git already gave, and an unfinished read is a timeout: never outside a work tree, no ignored files, or no commit.
- Work handed on from an owner's message carries the owner's words: a call shows what the owner wrote to that agent, newest first, 2,000 characters a message, 8,000 in all, or the code saying why not. Records keep that message from event schema 30 (lervo upgrade --apply).
- Write reverse header lines into records at the documentation bound: the bound no longer counts the ADR links that Lervo writes on Amended by and Superseded in part by lines
