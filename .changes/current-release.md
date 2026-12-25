<!-- lervo-release package="@lervo/cli" version="0.106.0" schema="1" -->

## What's changed

- A knowledge query lists the documents first and shows the passages that match best from all of them, and in an open turn it points to the owner rules instead of repeating them.
- A new decision record is compared with the older ones in one background cycle, so its author can learn of an undeclared difference before the merge.
- A refresh that cannot delete the copy it no longer needs says so with the error code, instead of saying that no copy is kept, and the next effect tries again.
- A session another session host runs counts as running, so an agent no longer gets a second session beside it and its transcript stays.
- A turn the core gave whose end was lost with its output is judged once as cut off when the app says so, and the agent gets its next work in the same session.
- Each turn is now judged against the agent's own instructions beside your rules, and the daily report counts how often each agent broke them.
- Hold a project's move to the Lervo store when its clone is cut to a shallow one while Lervo reads which knowledge files the base branch deleted, so a dropped record no longer comes back
- Keep a knowledge query's answer in the size an agent sees whole when headings are long, say when a document was not ranked, and name the command that prints an owner rule in full.
- Keep each bundle's knowledge ledger fold in its own file, so a commit's document check is not left without time by folding the store again, and name the commit's start in a check that ran out of time so the turn end makes up for it.
- Leave files a teammate landed on the local base branch out of a turn's own changed files when the turn, on another branch, rebased onto or merged them.
- Lervo judges the lines a commit wrote against the owner rules that cover its files, and sends each confirmed break back at the next tool call in that checkout, so the agent corrects it while it still works.
- Read the attention issues of store upkeep in one named step; what attention shows is unchanged.
- Remove the checkouts background knowledge work made for a batch as soon as that batch is recorded, instead of keeping two for each batch until the whole backlog is done
- Show which repository holds the knowledge cycle slot, in which step and since when, in the status and, while others wait, in the attention list
- Show, for each owner rule, which of the owner's words the independent check compared with which part of the rule and how it judged them, also when it agreed.
- Showing a replaced or retired owner rule now says that it ended, why, and which rule replaced it, instead of saying it stays in force.
- Take turns between canonical assessment and normalization, so a repository with a long assessment list gets its documents normalized meanwhile
- Terminal coverage and repository health show cited references as unknown when a turn's last message was not received, and a Stop that cannot keep its governance check records that stage as failed
- The command that brings a closed worktree back works after a close was killed while Git removed the worktree.
- The conversation list no longer waits on Git to list every worktree of every project, so the app's start screen gets its conversations sooner on a Mac with many worktrees.
- The daily owner rule report's CI runs are read outside the knowledge cycle, so other repositories no longer wait for GitHub's answers, and a failed read keeps its reason.
- The knowledge store move takes normalization and lineage records Lervo wrote and nobody committed from the checkout, so they no longer hold the move; owner rules and edited records still do.
- Two processes that update who said an owner rule at the same time no longer lose the owner's newer words or the kept rule checks.
- When a reset undoes knowledge Lervo merged, the lost requirement is written again instead of the repository being recorded as current without it.
- Worktrees that agents made inside their places close once their work landed and nothing used them for a day. Lervo keeps what brings each back for 30 days, and those with changes that are not committed or not landed stay.
