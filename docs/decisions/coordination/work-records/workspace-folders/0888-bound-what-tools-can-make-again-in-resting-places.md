# ADR-0888: Bound what tools can make again in resting places

Status: `accepted`
Decision date: 2026-12-22
Related: [ADR-0703](../0703-let-nothing-of-lervos-keep-a-finished-worktree.md), [ADR-0868](../0868-carry-out-what-git-ignores-instead-of-sorting-it.md), [ADR-0869](../0869-close-the-places-agents-left.md) ([closing](../../../../specifications/knowledge/work-records/closing.md))

## Context

Every agent works in a worktree of its own, and each one builds and installs there. Lervo judged which of those directories a tool can make again only when a worktree closed. While a conversation went on, nothing bounded them, whatever the language: anyone who runs several agents meets this.

An agent also makes worktrees of its own inside its place, for one task each. On the owner's Mac on 2026-12-22 one place of a Python and TypeScript repository held 32.6 GiB that way, in 41 registered worktrees, each with its own environment and caches.

A first attempt shared one build folder between the Rust builds of this repository. It helped one tool in one repository, and was not merged.

## Decision

1. **Marked output in resting places stays within one bound for the whole host: 10 GiB.** It is `RESTING_OUTPUT_LIMITS` in `apps/cli/src/resting-output.ts`.
2. **The marks a closing already trusts decide, and nothing else.** A directory counts when Git ignores it whole, the tool that made it marked it, and no other repository is inside. No tool or directory name is added. What carries no mark may be the only copy, so it stays, however large.
3. **A place is a worktree Lervo made, with every registered worktree inside it.** The owner's own checkouts are never looked at.
4. **A place rests when no process works in it and nothing used it for 6 hours.** Its newest launch record, its coordination record, Git's index and `HEAD` log, and the top of each marked directory say when it was last used.
5. **The place at rest longest is cleared first, its largest directory first, until the rest is within the bound.** Right before, the place is looked at again, and the process table before each directory.
6. **A pass starts when a session ends, at most once in 6 hours.** A place comes to rest at no other time. Nothing looks by the clock, and the start of the core, when the owner waits for the ADE, starts none.
7. **A pass is a process of its own at the lowest CPU priority,** stopped after 30 minutes. A directory first moves into the worktree's Git directory in one step, so a stopped pass never leaves half of one in place.
8. **The core's log says what each pass did:** the bytes before and after, and the counts of directories cleared and failed, and of places in use, used recently, and unread.

## Consequences

- The first build or install in a cleared place runs again in full.
- Places in use, or used within 6 hours, are outside the bound.
- Output no tool marked is not bounded. A tool that follows the cache directory convention is covered without a change to Lervo.
- Sizes are what `du` reports. Where a package manager shares blocks between copies, less disk comes free than that.
- A process that works on a place from a directory outside it is not seen. The rest time makes that unlikely, and what it loses can be made again.
