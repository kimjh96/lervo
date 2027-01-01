# ADR-1194: Give a process the time Lervo was too busy to read it

Status: `accepted`
Decision date: 2026-12-31
Amends: [ADR-0892](0892-run-a-time-limited-process-through-one-owner.md)
Related: `pli_60516b1208564377dec4d1b6`

## Context

The check of memory whose ground moved failed about one time in six on the owner's Mac: 151 failures in the host log from 2026-12-29 to 2026-12-31, each `unclassified_failure`, in `readGroundTree`, `tipsSince`, or `changesSince`. The Git commands it runs take about 0.1 seconds and have a limit of 20 seconds.

A pipe holds 64 KB. The files of one project are 543 KB of `git ls-tree`, so Git writes a part and waits until Lervo reads it. Several projects are judged in one process, and while one of them reads its store without giving the event loop back, nobody reads another one's Git. Sampled each second at a load average of about 50, that process was blocked for 159.9 seconds in a row after its start, and later for 24.6 and 13.5 seconds, each time in SQLite. When the limit passes in such a block, Git is stopped although it only waited for Lervo.

ADR-0892 keeps an answer that was already written. It does not help an answer that is longer than the pipe, because that one could not be written yet. With a limit of 2 seconds and a block of 3, `git ls-tree` was stopped after 262,144 of 543,195 bytes, and `git rev-parse`, whose answer fits, was not. The old failures did not say why, so that they had this cause is concluded from these scenes and not read from them.

## Decision

1. **The time this process was too busy to read is given again, once.** When a limit passes, `packages/bounded-process/src/exec-file.ts` asks how long the event loop was busy since the process started. At half of the limit or more, the process gets that time again, at most one limit more. Below that it is stopped at its limit, as before.
2. **A failure says what the process was given.** `stoppedAtLimit(error)` answers the limit and the time given beyond it, and null for a process that failed by itself.
3. **A Git read of agent memory names its failure.** `packages/repository-knowledge-runtime/src/git-read-error.ts` gives the fixed code, the Git subcommand, and why: the limit, the exit code, the system's code, or the signal. It names no argument and no text of Git's own. The codes are `agent_memory_ground_base_unread`, `agent_memory_ground_tree_unread`, `agent_memory_ground_log_unread`, and `git_objects_unread`.

## Rejected alternatives

- **A longer limit.** It takes only a longer block, and a Git that really hangs is then noticed later every time.
- **Run each project's judgments in a process of its own.** Every resident process holds its own code and stores, and any other synchronous step could still block its own Git.
- **Read the limit from the process's own CPU time.** A process that waits for a slow disk uses none, so one that hangs would never be stopped.

## Consequences

- A process that hangs while Lervo is busy can take up to twice its limit. A caller with a total deadline keeps it by its own means.
- A block longer than the limit that starts again right after the first can still stop a good answer. The failure then says how much time was given.
- What blocks the process is still there. The ground check reads every work record of a project in each pass; `pli_ab9d7001d3477dfa1f160d76` holds that.
- `packages/bounded-process/test/exec-file.test.ts` holds decisions 1 and 2, and `packages/repository-knowledge-runtime/test/git-read-error.test.ts` holds decision 3.
