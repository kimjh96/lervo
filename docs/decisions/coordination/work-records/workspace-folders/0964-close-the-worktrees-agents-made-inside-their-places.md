# ADR-0964: Close the worktrees agents made inside their places

Status: `accepted`
Decision date: 2026-12-25
Amended by: [ADR-1122](1122-bound-what-tools-can-make-again-in-the-files-of-closed-worktrees.md) (decision 5: carried build output shares the bound on resting output, and may go before the 30 days)
Amends: [ADR-0888](0888-bound-what-tools-can-make-again-in-resting-places.md) (a pass closes finished worktrees inside places first, and decisions 6 and 8 cover both), [ADR-0703](../0703-let-nothing-of-lervos-keep-a-finished-worktree.md) (decision 9 here: each close has its own refs, record, and lock), [ADR-0222](../../../execution/orchestration/0222-isolated-agent-workspace-lifecycle.md) (finished worktrees agents made inside a Lervo place close without repository policy or an ownership marker, and a copy of each change in the default branch counts as landed)
Amended by: [ADR-1122](1122-bound-what-tools-can-make-again-in-the-files-of-closed-worktrees.md) (carried output that tools can make again may go before its 30 days)
Related: [ADR-0868](../0868-carry-out-what-git-ignores-instead-of-sorting-it.md), [ADR-0869](../0869-close-the-places-agents-left.md) ([closing](../../../../specifications/knowledge/work-records/closing.md))

## Context

An agent keeps one place and makes a worktree inside it for each task. When the task lands, the agent goes on in the same place, and nothing closes the worktree.

On the owner's Mac on 2026-12-25 one project had 465 registered worktrees. 424 of them were in directories agents made inside their places. Against the default branch, the work of those 424 was:

| Work                            | Clean | Tracked changes | Untracked files only | Total |
| ------------------------------- | ----- | --------------- | -------------------- | ----- |
| `HEAD` is in the default branch | 180   | 82              | 7                    | 269   |
| A copy of each change is        | 19    | 8               | 0                    | 27    |
| Not landed                      | 77    | 47              | 4                    | 128   |

Two rules together left them all:

- Lervo closes the worktrees whose paths it derives itself (`apps/cli/src/made-worktrees.ts`). One an agent named is not among them, so nothing looked at it.
- A place that holds another repository among its ignored files stays, because removing the place would take that repository. So these worktrees also kept the places around them.

The check for landed work (`apps/cli/src/hosted-branch-merged.ts`) also missed the 27 copies. It took every commit beyond the upstream for the worktree's own, and the local default branch of this project is 3,285 commits ahead of its upstream. Without an upstream it found no copies at all.

ADR-0888 bounds the marked output in them. It leaves their files, and the worktrees stay registered.

## Decision

1. **The pass over resting places first closes the finished worktrees inside them.** It looks only at registered worktrees strictly inside a place Lervo made. The owner's own checkouts, and worktrees anywhere else, are never looked at.
2. **A worktree is finished when its work landed and it rested.** The default branch holds its `HEAD`, or a copy of each of its changes. Nothing used the worktree itself for 24 hours, the rest of ADR-0869, and no process works in it. Its agent may still work in the place around it.
3. **Only a commit that neither the default branch nor its upstream holds is looked for as a copy.** This also decides which of Lervo's own branches go. A merge among them still counts as work.
4. **What keeps a worktree at a conversation's close keeps it here.** A change that is not committed, another repository inside, or a lock leaves it where it is. Lervo asks the same function in both cases, and `git worktree remove` runs without `--force`.
5. **It goes with the same way back.** The report, the ref, and the files Git ignores are kept for 30 days. Its entry carries `insidePlace`, so nothing says a conversation closed. The place, its conversation, and every branch stay.
6. **The deepest goes first, and the restore commands run the other way.** A worktree that held another can go in the same pass, and comes back before what was inside it.
7. **A pass starts no further one after 15 minutes,** half of the time a pass may take, so the bound on output still gets its turn. What is left waits for the next pass. If the closing fails, the output is bounded all the same.
8. **The log says why each other one stays,** under `worktrees` in the `resting_output` line.

9. **A close is one step with an identity of its own.** This holds for every worktree Lervo closes, also at a conversation's close and at its owner's removal.
   - Closes of one path wait for each other, across processes. The second finds nothing there and leaves the record of the first (`gone`).
   - Its record, its refs, and the directory of its files carry a name no other close has. A close that is taken back takes back only those. An agent may make a worktree again at a path that closed, and closing that one leaves the first record whole.
   - The record names the worktree by the time Git made it (`madeAt`). Only a close that died, with the same worktree still there, is taken over by the next.
   - The record is taken back only while Git still has the worktree. Git lets go of it before a removal fails on a file it cannot delete, and then only the record brings it back.
10. **A directory a process works in is recognized by any name.** `lsof` prints bytes outside ASCII as escapes when the locale is C or unset, which it is for the resident core. Lervo asks for that one spelling and reads it back.

## Measured before the change

The pass ran on the owner's Mac on 2026-12-25 with its last step, the removal, left out. It still used the old check for landed work.

| Of the 424                         | Count |
| ---------------------------------- | ----- |
| Would close                        | 151   |
| Not landed, 27 of them copies      | 155   |
| Landed, with changes not committed | 84    |
| Landed, used within 24 hours       | 31    |
| Landed, a process works there      | 2     |
| Landed, another repository inside  | 1     |

It took 217 seconds at low priority: 69 to compare commits, 45 to find the last use, 88 to check what would be lost, and 14 to read processes. The time of the removals is not in it. Every pass looks again at the worktrees that stay, at most once an hour.

## Alternatives not taken

- **Close them when the conversation closes.** An agent's own conversation stays for weeks, and that is where they pile up.
- **Remove the ones with changes too, and carry the changes out.** 137 of the 424 have tracked changes. Lervo cannot tell a leftover from work someone still wants.
- **Ask agents to remove their own.** It depends on every agent and provider remembering, and it leaves those already there.

## Consequences

- An agent that comes back to a finished worktree after a day finds it gone, and runs the command in the report.
- Carried files free no disk until the 30 days end. Output that carries a tool's mark is not carried, so it frees its space at once.
- A landed worktree with uncommitted changes stays, and the log counts it. In the project above that is 97 of 296.
- A branch of Lervo's own that holds only copies now also goes in a repository without an upstream. Its commit stays under a ref for 30 days.
- `git cherry` finds the copies, so two rules of Git's hold. It ignores whitespace, and it finds a copy that the default branch took and reverted later. Both count as landed. The commit stays for 30 days, and the branch stays.
- A release before this one lists such an entry as one closed conversation. It reads the rest of the report as before, and nothing is lost.
- A process that works on a worktree from a directory outside it is not seen. The rest and the way back cover that.
- Sizes from `du` count blocks that copies share more than once, so the disk that comes free is less than the sum. It has to be measured in the installed product.

## Not tested

- A file written in a worktree after its files were carried out and before Git removes it. Git refuses when it is untracked and not ignored. An ignored one goes with the worktree.
- A report at its bounds of 1,024 entries and 8 MiB, and a pass stopped at its 30 minutes.
