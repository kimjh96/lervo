# ADR-0962: Close the worktrees agents made inside their places

Status: `accepted`
Decision date: 2026-12-25
Amends: [ADR-0888](0888-bound-what-tools-can-make-again-in-resting-places.md) (a pass closes finished worktrees inside places first, and decisions 6 and 8 cover both)
Related: [ADR-0703](../0703-let-nothing-of-lervos-keep-a-finished-worktree.md), [ADR-0868](../0868-carry-out-what-git-ignores-instead-of-sorting-it.md), [ADR-0869](../0869-close-the-places-agents-left.md) ([closing](../../../../specifications/knowledge/work-records/closing.md))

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
- A process that works on a worktree from a directory outside it is not seen. The rest and the way back cover that.
- Sizes from `du` count blocks that copies share more than once, so the disk that comes free is less than the sum. It has to be measured in the installed product.
