<!-- lervo-release package="@lervo/cli" version="0.82.0" schema="1" -->

## What's changed

- Add lervo work wait --pr <number>: a worker that ends its turn while a background watch runs on its own pull request's checks stays with its work, shows as waiting for PR #n checks, is woken when the watch ends, and follows rule 2 only after a deadline of at most 60 minutes.
- After a sleep or an app restart, turns cut off while the work records could not be read are ended and given again once they can be, and the sessions the app says run are known to run before anything can fail, so calls no longer wait until the app is connected
- Back a turn's `@Name` only when a work change of that turn reached that agent, and judge the names of a turn that ends while its command still runs as its words go out, so naming the requester above one's work shows as not sent.
- Close again also carries out a package's untagged dist from before builds tagged it, when the default branch holds the worktree's commit; it stays restorable for 30 days.
- Close again, each time the resident core starts, a finished conversation whose worktrees were left, once every left worktree would go by the same close rules.
- Give each team agent the owner's own instructions (persona, focus, habit) with lervo agent instructions add|list|retire, checked against the owner's words and sent with its room at every start and compaction.
- Let the agent that asked for work take its result at once with lervo work done, under the same review approvals as the end of its turn.
- Owner-rule capture reads one work record's messages as one exchange, so a correction wins, and a choice for one feature makes no rule
- Read an open knowledge pull request against its own base in a store plan from the checkout's own main, so rules the owner retired locally stay retired.
- Recognize a mention when a Korean particle is written right after the teammate's name, so the core judges it and the ADE shows it.
- Remove a finished conversation's worktree when only Lervo's own files, pnpm package folders, or commits only its reflog reaches kept it; Lervo's files and those commits stay restorable for 30 days.
- Show a knowledge write that is still running as in progress in status and health, without advising lervo knowledge materialize --recover; only an interrupted write asks for recovery.
- The core answers work.read, which tells the ADE what work a backed `@Name` in an agent's message went with and how that work stands now
