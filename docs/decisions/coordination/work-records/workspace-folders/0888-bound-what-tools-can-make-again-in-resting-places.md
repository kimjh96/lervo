# ADR-0888: Bound what tools can make again in resting places

Status: `accepted`
Decision date: 2026-12-22
Amended by: [ADR-0926](0926-know-output-its-tool-could-not-mark.md) (decision 2: untagged output a tag covered elsewhere counts too), [ADR-0964](0964-close-the-worktrees-agents-made-inside-their-places.md) (a pass closes finished worktrees inside places first, and decisions 6 and 8 cover both), [ADR-1122](1122-bound-what-tools-can-make-again-in-the-files-of-closed-worktrees.md) (decisions 1 and 3: the files carried out of closed worktrees share the bound), [ADR-1153](1153-judge-output-by-the-use-of-each-directory.md) (decisions 3, 4, 5, and 8: each directory is judged by its own last use)
Related: [ADR-0703](../0703-let-nothing-of-lervos-keep-a-finished-worktree.md), [ADR-0868](../0868-carry-out-what-git-ignores-instead-of-sorting-it.md), [ADR-0869](../0869-close-the-places-agents-left.md), [ADR-1204](1204-leave-temporary-folders-to-the-system-that-clears-them.md) (why temporary folders are outside the bound) ([closing](../../../../specifications/knowledge/work-records/closing.md))

## Context

Every agent works in its own worktree, and builds and installs there. Lervo judged which of those directories a tool can make again only when a worktree closed. While a conversation went on, nothing bounded them, whatever the language: anyone who runs several agents meets this.

An agent also makes worktrees of its own inside its place, one per task. On the owner's Mac on 2026-12-22 one place of a Python and TypeScript repository held 32.6 GiB that way, in 41 registered worktrees, each with its own environment and caches.

A first attempt shared one build folder between the Rust builds of this repository. It helped one tool in one repository, and was not merged.

## Decision

1. **Marked output in resting places stays within one bound for the whole host: 10 GiB.** It is `RESTING_OUTPUT_LIMITS` in `apps/cli/src/resting-output.ts`.
2. **The marks a closing already trusts decide, and nothing else.** A directory counts when Git ignores it whole, the tool that made it marked it, and no other repository is inside. No tool or directory name is added. What carries no mark may be the only copy, so it stays, however large.
3. **A place is a worktree Lervo made, with every registered worktree inside it.** The owner's own checkouts are never looked at.
4. **A place rests when no process works in it and nothing used it for 6 hours.** Its newest launch record, its coordination record, Git's index and `HEAD` log, and the top of each marked directory say when it was last used.
5. **The place at rest longest is cleared first, its largest directory first, until the rest is within the bound.** Right before, the place is looked at again, and the process table before each directory.
6. **A pass starts when a place can have come to rest, at most once an hour.**
   - A place in use can rest only once its session ends, so each end asks for a pass.
   - For a place used too recently, the pass says when it can have rested, and one timer waits for the first of them. No timer is left once no such place is.
   - A pass that failed, or whose outcome cannot be read, did not answer for the places, so another starts an hour after it began.
   - The start of the core, when the owner waits for the ADE, starts none.
   - Until 2026-12-24 a pass started only when a session ended, at most once in 6 hours, on the assumption that no place could rest sooner. That is wrong for a place that had rested for part of the 6 hours at the last pass.
7. **A pass is a process of its own at the lowest CPU priority,** stopped after 30 minutes. A directory first moves into the worktree's Git directory in one step, so a stopped pass never leaves half of one in place.
8. **The core's log says what each pass did:** the bytes before and after, and the counts of directories cleared and failed, and of places in use, used recently, and unread. `restsAt` is when the first recently used place can have rested.

## Measured before the change to decision 6

The installed product was sampled about once an hour on the owner's Mac, from 2026-12-23T01:08Z to 22:39Z.

- Marked output in resting places was over 10 GiB in 16 of 22 samples, and over 20 GiB in 6.
- It stayed over 70 GiB for at least two hours, with 73.8 GiB as the largest sample.
- The next pass took it from 80.2 to 10.0 GiB.
- A sample took 11 to 194 seconds.

## Measured after the change to decision 6

The same sampler ran on the same Mac from 2026-12-24T01:36Z to 2026-12-25T00:58Z, with the change installed. Both days count only output that carries its own mark.

| Marked output in resting places | Before, 22 samples | After, 24 samples |
| ------------------------------- | ------------------ | ----------------- |
| Over 10 GiB                     | 16                 | 1                 |
| Over 20 GiB                     | 6                  | 1                 |
| Largest sample                  | 73.8 GiB           | 22.6 GiB          |

- **The one sample over the bound** was taken at 16:52Z. An hour later the sample was 7.0 GiB. The next largest was 7.0 GiB too, and no sample failed.
- **The pass's own log also counts output without a mark of its own** (ADR-0926), so its figures are larger and are not compared with the samples. In the same hours it holds 25 passes. Five found more than 10 GiB: 10.6, 13.6, 17.9, 18.9, and 129.6 GiB. All 25 ended at 9.96 GiB or less, with 525 directories cleared, none failed, and none unread.
- **The 129.6 GiB came to rest and went within about an hour.** The pass before it named 16:26Z as the first time a place could rest, and the core logged the clearing pass at about 17:04Z.
- **Limits.** The bound holds after each pass, not between two passes. Most agents had stopped at a usage limit for part of the second day, so less was built, and how much of the fall that explains is unknown. That no place in use lost anything was not measured.

## Consequences

- The first build or install in a cleared place runs again in full.
- Places in use, or used within 6 hours, are outside the bound.
- Output no tool marked is not bounded. A tool that follows the cache directory convention is covered without a change to Lervo.
- Sizes are what `du` reports. Where a package manager shares blocks between copies, less disk comes free than that.
- A process that works on a place from a directory outside it is not seen. The rest time makes that unlikely, and what it loses can be made again.
